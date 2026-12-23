// AD-13 reference: diamondfsd/luna-ai-cut 44e672b0b4117a449fc5128ccab1a9bf8233cfe1
// (MIT), electron/media/nasSyncService.ts syncItem:768-790. Probe the mapped
// path before relying on it. Here both roles need independent, read-only evidence.
import {closeSync,fstatSync,lstatSync,openSync,readSync,type BigIntStats} from 'node:fs';
import {createHash} from 'node:crypto';
import {isAbsolute,join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {checkedDir,disjoint} from './library.mts';
import {review,simulate} from './camera-review.mts';

type Scene=Parameters<typeof review>[0];
type Library=Scene['working'];
type Selection=Parameters<typeof review>[1];
const key=(s:string)=>s.normalize('NFKC').toLowerCase();
function rootId(path:string){
  if(!isAbsolute(path))throw Error('Expected absolute library root');
  const st=lstatSync(checkedDir(path),{bigint:true});
  return `${st.dev}:${st.ino}:${st.birthtimeNs}`;
}

// copies is the complete catalog of expected mappings, scoped to this camera
// and medium. A mapping alone is never evidence that its target still exists.
function stamp(st:BigIntStats){return st.isFile()&&st.nlink===1n?`${st.dev}:${st.ino}:${st.birthtimeNs}:${st.size}:${st.ctimeNs}:${st.mtimeNs}`:null}
function matchesDigest(path:string,st:BigIntStats,origin:NonNullable<Scene['origins']>[number],cachedDigests?:Record<string,string>){
  if(!Number.isSafeInteger(origin.bytes)||origin.bytes<0||st.size!==BigInt(origin.bytes)||!/^[a-f0-9]{64}$/.test(origin.sha256))return false;
  const expected=stamp(st);
  if(!expected)return false;
  const cacheKey=`${path}\0${origin.sha256}`;
  if(cachedDigests&&cachedDigests[cacheKey]===expected)return true;
  const fd=openSync(path,'r');
  try{
    if(stamp(fstatSync(fd,{bigint:true}))!==expected)return false;
    const hash=createHash('sha256'),buf=Buffer.allocUnsafe(256*1024);
    let total=0;
    while(total<origin.bytes){
      const n=readSync(fd,buf,0,Math.min(buf.length,origin.bytes-total),null);if(!n)return false;
      total+=n;hash.update(buf.subarray(0,n));
    }
    const ok=hash.digest('hex')===origin.sha256&&stamp(fstatSync(fd,{bigint:true}))===expected&&stamp(lstatSync(path,{bigint:true}))===expected;
    if(ok&&cachedDigests)cachedDigests[cacheKey]=expected;
    return ok;
  }finally{closeSync(fd)}
}
function collect(lib:Library,origins=new Map<string,NonNullable<Scene['origins']>[number]>(),cachedDigests?:Record<string,string>){
  const unavailable=()=>({library:{...lib,complete:false,copies:[]},rootId:null,objects:{} as Record<string,string>,digests:new Set<string>()});
  if(!lib.complete)return unavailable();
  try{
    const id=rootId(lib.root),copies:Library['copies']=[],objects:Record<string,string>={},digests=new Set<string>(),missing:string[]=[];
    const targetKey=(target:string)=>key(target.replace(/^\//,''));
    const targets=Map.groupBy(lib.copies,c=>targetKey(c.target)),sources=Map.groupBy(lib.copies,c=>key(c.source));
    for(const c of lib.copies){
      const parts=c.target.replace(/^\//,'').split('/');
      if(sources.get(key(c.source))!.length!==1||targets.get(targetKey(c.target))!.length!==1||
        parts.some(p=>!p||/[<>:"\\|?*\x00-\x1f]/.test(p)||/[. ]$/.test(p)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(p))){
        copies.push({...c,target:''});continue;
      }
      try{
        let parent=lib.root;
        for(const part of parts.slice(0,-1))parent=checkedDir(join(parent,part));
        const target=join(parent,parts.at(-1)!),st=lstatSync(target,{bigint:true}),pin=stamp(st);
        if(!pin)throw Error('Ambiguous file');
        const origin=origins.get(c.source);
        if(origin&&c.version===origin.version&&matchesDigest(target,st,origin,cachedDigests))digests.add(c.source);
        objects[c.source]=pin;
        copies.push(c);
      }catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')missing.push(c.source);else copies.push({...c,target:''})}
    }
    if(rootId(lib.root)!==id)return unavailable();
    return {library:{...lib,copies,missing},rootId:id,objects,digests};
  }catch{return unavailable()}
}

function scanCameraReview(scene:Scene,selection:Selection,cachedDigests?:Record<string,string>){
  if(scene.working.root&&scene.archive.root)disjoint(scene.working.root,scene.archive.root);
  const origins=new Map<string,NonNullable<Scene['origins']>[number]>();
  if(selection.mode==='synced')for(const hits of Map.groupBy(scene.origins??[],o=>key(o.source)).values()){
    const [o]=hits;
    if(hits.length===1&&o.camera===scene.camera&&o.media===scene.media&&o.revision===scene.revision)origins.set(o.source,o);
  }
  const working=collect(scene.working),archive=collect(scene.archive,origins,cachedDigests);
  const checked={...scene,working:working.library,archive:archive.library};
  const summary=review(checked,selection,archive.digests);
  const pins=(role:typeof working)=>({root:role.rootId,files:summary.rows.map(r=>role.objects[r.path]??null)});
  return {checked,archiveDigests:archive.digests,evidence:{summary,working:pins(working),archive:pins(archive)}};
}

export function collectCameraReview(scene:Scene,selection:Selection,cachedDigests?:Record<string,string>){
  return scanCameraReview(scene,selection,cachedDigests).evidence;
}

type Evidence=ReturnType<typeof collectCameraReview>;
function unchanged(prior:Evidence,fresh:Evidence){
  return fresh.summary.revision>prior.summary.revision&&isDeepStrictEqual(fresh,{
    ...prior,summary:{...prior.summary,revision:fresh.summary.revision}});
}
export function recheckCameraConsent(prior:Evidence,scene:Scene,selection:Selection){
  const fresh=collectCameraReview(scene,selection);
  const current=unchanged(prior,fresh);
  return {state:current?'Current' as const:'Review again' as const,evidence:fresh};
}

// Keep review fields at the top level for existing summary and dependency readers.
export function snapshot({summary,...proof}:Evidence){return {...summary,proof}}
export function simulateCameraReview(prior:Evidence['summary'] & {proof?:Omit<Evidence,'summary'>},scene:Scene,prefix:number,acceptRisk:boolean,cachedDigests?:Record<string,string>){
  const {proof,...summary}=prior;
  if(summary.state!=='Review'||!Number.isSafeInteger(summary.revision)||scene.revision<=summary.revision)throw Error('New preflight scan required');
  const {checked,evidence,archiveDigests}=scanCameraReview(scene,summary.selection,cachedDigests);
  if(!proof||!unchanged({...proof,summary},evidence))return {state:'Review again' as const,review:snapshot(evidence)};
  return simulate(summary,checked,prefix,acceptRisk,archiveDigests);
}
