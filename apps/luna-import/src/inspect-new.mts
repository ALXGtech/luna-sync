import {DatabaseSync} from 'node:sqlite';
import {lstatSync,readdirSync,openSync,closeSync,readSync} from 'node:fs';
import {basename,join,resolve} from 'node:path';
import {checkedDir,disjoint} from './library.mts';
import {archivePin} from './archive-identity.mts';
import {scanCache,stamp} from './inspect-scan-cache.mts';
import {original} from './index.mts';
import {directory} from './source.mts';

const key=(name:string)=>name.normalize('NFKC').toLowerCase();
const blocked=(state:string)=>({state,rows:[],inspectNew:[],restoreCandidates:[]});
type Entry={path:string,bytes:number|null,signature:string}; // null is a directory, never a content candidate

export function checkOfflineDatabase(path:string){
  const st=lstatSync(path);
  if(!st.isFile()||st.nlink!==1)throw Error('Unsafe history');
  // Offline rollback-mode database only. Never open a WAL that could need shared memory.
  for(const suffix of ['-wal','-shm','-journal'])if(lstatSync(path+suffix,{throwIfNoEntry:false}))throw Error('Active history');
  const fd=openSync(path,'r'),versions=Buffer.alloc(2);
  try{if(readSync(fd,versions,0,2,18)!==2||versions[0]!==1||versions[1]!==1)throw Error('Unsupported history')}finally{closeSync(fd)}
}
function snapshot(profile:string){
  const path=join(checkedDir(profile),'history.sqlite');checkOfflineDatabase(path);
  const db=new DatabaseSync(path,{readOnly:true});
  try{
    db.exec('BEGIN');
    const roots=db.prepare('SELECT role,path FROM roots').all();
    const receipts=db.prepare("SELECT media,source,name,bytes,sha256 FROM receipts WHERE role='archive'").all();
    for(const r of receipts)if(typeof r.name!=='string'||!original(r.name)||typeof r.media!=='string'||!r.media||r.source!==directory+r.name||typeof r.bytes!=='number'||!Number.isSafeInteger(r.bytes)||r.bytes<0||!(/^[a-f0-9]{64}$/).test(String(r.sha256)))throw Error('Invalid receipt');
    const targets=new Set(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='partials'").get()?
      db.prepare('SELECT target FROM partials').all().map(r=>String(r.target).toLowerCase()):[]);
    return {roots,receipts,targets};
  }finally{db.close()}
}

function inventory(root:string){
  const entries:Entry[]=[];
  function walk(parent:string){
    for(const leaf of readdirSync(join(root,parent)).sort()){
      const path=join(parent,leaf),st=lstatSync(join(root,path),{bigint:true});
      if(st.isSymbolicLink())throw Error('Redirected entry');
      if(st.isDirectory()){
        if(!parent&&leaf.toLowerCase()==='.luna-import')continue;
        entries.push({path,bytes:null,signature:''});walk(path);
      }else if(st.isFile())entries.push({path,bytes:Number(st.size),signature:stamp(st)});
      else throw Error('Unsupported entry');
    }
  }
  walk('');return entries;
}

export type InspectNewOptions={fastPresent?:boolean;focusNames?:ReadonlySet<string>};
export async function inspectNew(catalog:unknown,media:string,profile:string,archive:string,refresh=false,options?:InspectNewOptions){
  const c=catalog as {state?:unknown,names?:unknown}|null;
  if(c?.state!=='ready'||!Array.isArray(c.names)||!c.names.every(n=>typeof n==='string'&&original(n))||!media.trim())return blocked('Invalid catalog');
  const names:string[]=c.names,counts=new Map<string,number>();
  for(const name of names)counts.set(key(name),(counts.get(key(name))??0)+1);
  let root:string,history:ReturnType<typeof snapshot>;
  try{disjoint(profile,archive);root=checkedDir(resolve(archive))}catch{return blocked('Folder unavailable')}
  try{history=snapshot(resolve(profile))}catch{return blocked('History unavailable')}
  const binding=history.roots.find(r=>r.role==='archive');
  if(!binding)return blocked('History unavailable');
  if(String(binding.path).toLowerCase()!==root.toLowerCase())return blocked('Folder unavailable');
  try{
    for(const r of history.roots)if(r.role!=='archive')disjoint(String(r.path),root);
    const pin=archivePin(profile,root);
    const entries=inventory(root),cache=scanCache(profile,root,refresh);
    const fastPresent=options?.fastPresent===true&&!refresh,focus=options?.focusNames;
    const rows=[];
    for(const name of names){
      if(focus&&!focus.has(name))continue;
      const k=key(name),named=entries.filter(f=>key(basename(f.path))===k);
      const receipt=history.receipts.find(r=>key(String(r.name))===k);
      let state:string,paths=named.map(f=>f.path);
      if(counts.get(k)!==1||named.length>1||named.some(f=>f.bytes===null||basename(f.path)!==name)||
        (receipt&&(receipt.media!==media||receipt.source!==directory+name)))state='Conflict';
      else if(history.targets.has(join(root,name).toLowerCase()))state='Target reserved';
      else if(!receipt)state=named.length?'Found':'New';
      else if(fastPresent&&named.length===1){
        const f=named[0];
        if(f.bytes!==receipt.bytes)state='Conflict';
        else{
          const cachedHash=cache.peek(f.path,f.signature);
          state=cachedHash!==undefined?(cachedHash===receipt.sha256?'Cached candidate':'Conflict'):'Present matching receipt';
        }
      }
      else{
        const matches:string[]=[],cachedMatches:string[]=[];let skipped=false;
        for(const f of named.length?named:entries){
          if(f.bytes!==receipt.bytes)continue;
          const result=cache.check(f.path,f.signature);skipped ||= result.cached;
          if(result.hash===receipt.sha256)(result.cached?cachedMatches:matches).push(f.path);
        }
        if(matches.length||cachedMatches.length)paths=[...matches,...cachedMatches];
        if(skipped)state=matches.length>1?'Conflict':paths.length===1&&matches.length+cachedMatches.length===1?'Cached candidate':'Needs content check';
        else state=matches.length===1?'Matches receipt':matches.length||named.length?'Conflict':'Previously removed';
      }
      rows.push({name,source:directory+name,state,paths,...(state==='Previously removed'&&receipt?{receipt:{bytes:Number(receipt.bytes),sha256:String(receipt.sha256)}}:{})});
    }
    const list=(state:string)=>rows.filter(r=>r.state===state).map(r=>r.name);
    if(archivePin(profile,root)!==pin)return blocked('Scan incomplete');
    return {state:'ready',root,media,rows,inspectNew:list('New'),restoreCandidates:list('Previously removed'),bodyBytesRead:cache.finish(entries)};
  }catch{return blocked('Scan incomplete')}
}
