// D02-D05: camera deletion review, fresh archive integrity verification,
// durable intent journal, and read-only reconciliation.
import {closeSync,fstatSync,lstatSync,openSync,readFileSync,readSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {join,posix} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {cameraReviewJobs,destination} from './personal-destinations.mjs';
import {historyPath} from '../../luna-import/src/library.mts';
import {collectCameraReview,simulateCameraReview,snapshot} from '../../luna-import/src/camera-review-evidence.mts';
import {reconcile} from '../../luna-import/src/camera-review.mts';
import {directory} from '../../luna-import/src/source.mts';

const pathOk=p=>typeof p==='string'&&p.startsWith('/')&&!p.includes('\\')&&p.slice(1).split('/').every(x=>x&&x!=='.'&&x!=='..');
const medium=p=>p.split('/')[1];
const isInternalMedia=m=>typeof m==='string'&&m.endsWith('-internal');
const JOURNAL_FILE='camera-delete-journal.json';

export function fileStatPin(filePath,expectedBytes){
  if(!Number.isSafeInteger(expectedBytes)||expectedBytes<0)return null;
  try{
    const st=lstatSync(filePath,{bigint:true});
    if(!st.isFile()||st.nlink!==1n||st.size!==BigInt(expectedBytes))return null;
    return `${st.dev}:${st.ino}:${st.birthtimeNs}:${st.size}:${st.ctimeNs}:${st.mtimeNs}`;
  }catch{return null}
}

export function verifyArchiveDigest(filePath,expectedBytes,expectedSha256,cachedPins){
  if(!Number.isSafeInteger(expectedBytes)||expectedBytes<0||!/^[a-f0-9]{64}$/.test(String(expectedSha256)))return false;
  const pin=fileStatPin(filePath,expectedBytes);
  if(!pin)return false;
  const cacheKey=`${filePath}\0${expectedSha256}`;
  if(cachedPins&&cachedPins[cacheKey]===pin)return true;
  try{
    const fd=openSync(filePath,'r');
    try{
      const fst=fstatSync(fd,{bigint:true});
      if(`${fst.dev}:${fst.ino}:${fst.birthtimeNs}:${fst.size}:${fst.ctimeNs}:${fst.mtimeNs}`!==pin)return false;
      const hash=createHash('sha256'),buf=Buffer.allocUnsafe(256*1024);
      let total=0;
      while(total<expectedBytes){
        const n=readSync(fd,buf,0,Math.min(buf.length,expectedBytes-total),null);if(!n)return false;
        total+=n;hash.update(buf.subarray(0,n));
      }
      const after=lstatSync(filePath,{bigint:true});
      const ok=hash.digest('hex')===expectedSha256&&after.isFile()&&after.nlink===1n&&
        `${after.dev}:${after.ino}:${after.birthtimeNs}:${after.size}:${after.ctimeNs}:${after.mtimeNs}`===pin;
      if(ok&&cachedPins)cachedPins[cacheKey]=pin;
      return ok;
    }finally{closeSync(fd)}
  }catch{return false}
}

// Empirically proven v1.2.7 cascade (2026-12-12):
// CODE_DELETE_FILES(12) on VID_*.mp4 in /storage_internal/DCIM/Camera01/ cascades
// to its exact matching LRV_*.lrv and leaves all other files untouched.
// Standalone IMG_*.jpg/.jpeg in /storage_internal/DCIM/Camera01/ have no companion
// files; pairs (RAW/DNG, sidecars), LIV_*, and orphans stay cascadeKnown=false.
function provenCascadePaths(filesInVolume,cascadeProven){
  const allowed=new Set();
  if(!cascadeProven)return allowed;
  const byStem=new Map();
  for(const p of filesInVolume){
    const {dir,name,ext}=posix.parse(p);
    const motion=/^(vid|liv|lrv)_(.+)$/i.exec(name);
    const key=JSON.stringify([dir,motion?'motion':'stem',(motion?.[2]??name).toLowerCase()]);
    let list=byStem.get(key);if(!list){list=[];byStem.set(key,list)}
    list.push({p,dir,name,ext,motion});
  }
  for(const members of byStem.values()){
    if(members.some(m=>m.dir+'/'!==directory))continue;
    const vids=members.filter(m=>m.motion&&m.motion[1].toLowerCase()==='vid'&&/^\.mp4$/i.test(m.ext));
    const lrvs=members.filter(m=>m.motion&&m.motion[1].toLowerCase()==='lrv'&&/^\.lrv$/i.test(m.ext));
    if(vids.length===1&&vids.length+lrvs.length===members.length&&lrvs.length<=1){
      for(const m of members)allowed.add(m.p);
      continue;
    }
    if(members.length===1){
      const [only]=members;
      if(!only.motion&&/^img_[\w-]+$/i.test(only.name)&&/^\.jpe?g$/i.test(only.ext)){
        allowed.add(only.p);
      }
    }
  }
  return allowed;
}

function parentVidForLrv(lrvPath,presentSet){
  const {dir,name,ext}=posix.parse(lrvPath);
  if(!/^\.lrv$/i.test(ext))return null;
  const m=/^lrv_(.+)$/i.exec(name);
  if(!m)return null;
  const suffix=m[1].toLowerCase();
  const hits=[...presentSet].filter(p=>{
    const parsed=posix.parse(p);
    return parsed.dir===dir&&/^\.mp4$/i.test(parsed.ext)&&/^vid_(.+)$/i.test(parsed.name)&&parsed.name.slice(4).toLowerCase()===suffix;
  });
  return hits.length===1?hits[0]:null;
}

export function buildReconcileScene({serial,revision,inventory,probes,volume='storage_internal'}){
  const probeMap=probes&&typeof probes==='object'?probes:{};
  const files=(Array.isArray(inventory)?inventory.filter(p=>pathOk(p)&&medium(p)===volume):[]).map(path=>{
    const live=probeMap[path];
    const version=typeof live?.version==='string'&&live.version.trim()?live.version:'';
    return {path,version,favorite:false};
  });
  return {
    camera:serial||'unconfirmed',
    media:volume,
    revision,
    complete:Array.isArray(inventory),
    files,
    jobs:[],
    working:{root:'',complete:false,copies:[]},
    archive:{root:'',complete:false,copies:[]},
  };
}

export function buildCameraReviewState({profile,root,serial,revision,inventory,marks,selection,probes,cascadeProven=false,presentOnly=false,allowUnsavedManual=false,cachedPins,onProgress}){
  const rawTags=new Map(marks.filter(m=>pathOk(m.path)).map(m=>[m.path,m.favorite===true]));
  const paths=Array.isArray(inventory)?inventory.filter(pathOk):[...rawTags.keys()];
  const present=new Set(paths);
  const tags=presentOnly?new Map([...rawTags].filter(([p])=>present.has(p))):rawTags;
  if(!presentOnly)for(const p of tags.keys())if(!present.has(p))paths.push(p);
  const rawUnchecked=new Set(selection.unchecked??[]);
  const cascadedUnchecked=new Set(rawUnchecked);
  for(const p of paths){
    if(/\.lrv$/i.test(p)){
      const parent=parentVidForLrv(p,present);
      if(parent&&rawUnchecked.has(parent))cascadedUnchecked.add(p);
    }
  }
  const visibleSet=new Set(selection.visible??[]);
  const selectedSet=new Set(selection.selected??[]);
  const targetSet=new Set();
  for(const p of paths){
    if(!present.has(p))continue;
    const isReq=!cascadedUnchecked.has(p)&&(selection.mode==='selected'?visibleSet.has(p)&&selectedSet.has(p):tags.get(p)===false);
    if(isReq){
      targetSet.add(p);
      if(/\.lrv$/i.test(p)){
        const parent=parentVidForLrv(p,present);
        if(parent)targetSet.add(parent);
      }
    }
  }
  const volumes=Map.groupBy(paths,medium);
  let allJobs,queueChecked=true;
  try{allJobs=cameraReviewJobs(profile)}catch{queueChecked=false;allJobs=[]}
  const jobs=allJobs.filter(j=>pathOk(j.source)&&(!serial||!j.cameraSerial||j.cameraSerial===serial));
  const archive={root:root??'',complete:false,unmappedUnknown:true,copies:[]};
  const origins=[];
  const verifiedSet=new Set();
  const probeMap=probes&&typeof probes==='object'?probes:{};
  const verifiedPins=cachedPins&&typeof cachedPins==='object'?{...cachedPins}:{};

  if(serial&&root)try{
    const route=destination(profile,root,'archive',{existingOnly:true});
    archive.root=route.root;
    const db=new DatabaseSync(historyPath(route.profile),{readOnly:true});
    try{
      db.exec('PRAGMA busy_timeout=5000');
      const receipt=db.prepare('SELECT bytes,sha256 FROM receipts WHERE role=? AND media=? AND source=? AND name=?');
      const hasCompanionTable=!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='companion_receipts'").get();
      const compStmt=hasCompanionTable?db.prepare('SELECT name,source,bytes,sha256 FROM companion_receipts WHERE media=? AND original=?'):null;
      const verifiedGroups=[...Map.groupBy(jobs.filter(j=>j.root===route.root&&j.role==='archive'&&isInternalMedia(j.media)&&
        j.cameraSerial===serial&&j.state==='Verified'&&j.source===directory+j.name),j=>j.source)];
      const targetKeyCounts=new Map();
      for(const [,runs] of verifiedGroups){
        if(runs.length!==1)continue;
        const key=runs[0].name.normalize('NFKC').toLowerCase();
        targetKeyCounts.set(key,(targetKeyCounts.get(key)??0)+1);
      }
      const scopedGroups=verifiedGroups.filter(([source])=>targetSet.has(source));
      let checked=0;
      const total=scopedGroups.length;
      for(const [source,runs] of scopedGroups){
        const groupName=runs[0]?.name??posix.basename(source);
        try{
          if(runs.length!==1)continue;
          if(targetKeyCounts.get(runs[0].name.normalize('NFKC').toLowerCase())!==1){
            archive.copies.push({source,version:'',target:''});
            continue;
          }
          const [j]=runs,r=receipt.get('archive',j.media,source,j.name);
          if(!r||r.bytes!==j.bytes||r.bytes!==j.sourceBytes||r.sha256!==j.sha256||!/^[a-f0-9]{64}$/.test(r.sha256))continue;
          const live=probeMap[source];
          const liveVersion=typeof live?.version==='string'&&live.version.trim()?live.version:'';
          const versionMatches=Boolean(liveVersion&&live.size===r.bytes&&j.version===liveVersion);
          // If live camera probe matches the pinned job version+bytes AND reopened archive file matches bytes+sha256,
          // the original copy is proven. Otherwise map with empty version (presence-only, never eligible to delete).
          archive.copies.push({source,version:versionMatches?liveVersion:'',target:j.name});
          if(versionMatches&&verifyArchiveDigest(join(route.root,j.name),r.bytes,r.sha256,verifiedPins)){
            verifiedSet.add(source);
            origins.push({camera:serial,media:medium(source),revision,source,version:liveVersion,bytes:r.bytes,sha256:r.sha256});
            if(compStmt){
              const comp=compStmt.get(j.media,j.name);
              if(comp&&typeof comp.source==='string'&&pathOk(comp.source)&&/^[a-f0-9]{64}$/.test(String(comp.sha256))){
                const compLive=probeMap[comp.source];
                const compVersion=typeof compLive?.version==='string'&&compLive.version.trim()?compLive.version:'';
                const compOk=Boolean(compVersion&&compLive.size===comp.bytes);
                archive.copies.push({source:comp.source,version:compOk?compVersion:'',target:comp.name});
                if(compOk&&verifyArchiveDigest(join(route.root,comp.name),comp.bytes,comp.sha256,verifiedPins)){
                  verifiedSet.add(comp.source);
                  origins.push({camera:serial,media:medium(comp.source),revision,source:comp.source,version:compVersion,bytes:comp.bytes,sha256:comp.sha256});
                }
              }
            }
          }
        }finally{
          onProgress?.({phase:'review',done:++checked,total,name:groupName});
        }
      }
      archive.complete=true;
    }finally{db.close()}
  }catch{/* Unbound, offline or ambiguous archive stays Not checked. */}

  const evidences=[];
  const scenes=[];
  for(const [volume,files] of volumes){
    const visible=selection.visible.filter(p=>medium(p)===volume);
    const selected=selection.selected.filter(p=>medium(p)===volume);
    const cascadeSet=provenCascadePaths(files,cascadeProven&&volume==='storage_internal');
    const unchecked=paths.filter(p=>!tags.has(p)).filter(p=>!present.has(p)||/\.(mp4|jpe?g)$/i.test(p));
    const volSelection={...selection,visible,selected,unchecked:[...new Set([...unchecked,...[...cascadedUnchecked].filter(p=>medium(p)===volume)])],
      ...(allowUnsavedManual&&selection.mode!=='synced'?{allowUnsavedManual:true}:{}),
      ...(cascadeProven&&volume==='storage_internal'?{allowDisposableProxy:true}:{})};
    const scene={
      camera:serial||'unconfirmed',
      media:volume,
      revision,
      complete:Array.isArray(inventory)&&files.every(p=>present.has(p)),
      files:files.map(path=>{
        const live=probeMap[path];
        const version=typeof live?.version==='string'&&live.version.trim()?live.version:'';
        let fav=tags.has(path)?tags.get(path):null;
        if(fav===null&&/\.lrv$/i.test(path)){
          const parent=parentVidForLrv(path,present);
          if(parent&&tags.has(parent))fav=tags.get(parent);
        }
        return {path,version,favorite:fav,verified:verifiedSet.has(path),cascadeKnown:cascadeSet.has(path)};
      }),
      origins:origins.filter(o=>o.media===volume),
      jobs:jobs.filter(j=>medium(j.source)===volume).map(({id,role,source,state})=>({id,role:role==='work'?'working':role,source,state})),
      working:{root:'',complete:false,copies:[]},
      archive,
    };
    const ev=collectCameraReview(scene,volSelection,verifiedPins);
    evidences.push(ev);
    scenes.push({volume,scene,selection:volSelection,evidence:ev});
  }
  const rows=evidences.flatMap(e=>e.summary.rows);
  const eligible=evidences.reduce((n,e)=>n+e.summary.count,0);
  const requestedEligible=rows.filter(r=>!r.reasons.length&&r.requested&&!/\.lrv$/i.test(r.path)).length;
  return {
    dryRun:requestedEligible===0,
    queueChecked,
    root,
    rows,
    eligible,
    requestedEligible,
    scenes,
    verifiedPins,
    probes:probeMap,
  };
}

export function personalCameraReview(input){
  const state=buildCameraReviewState(input);
  return {
    dryRun:state.dryRun,
    queueChecked:state.queueChecked,
    root:state.root,
    rows:state.rows,
    eligible:state.eligible,
    requestedEligible:state.requestedEligible,
  };
}

function journalPath(profile){return join(profile,JOURNAL_FILE)}
function writeJournalAtomic(profile,journal){
  const target=journalPath(profile),tmp=target+'.tmp.'+randomUUID();
  writeFileSync(tmp,JSON.stringify(journal,null,2)+'\n','utf8');
  renameSync(tmp,target);
}
export function readCameraDeleteJournal(profile){
  try{
    const raw=JSON.parse(readFileSync(journalPath(profile),'utf8'));
    if(!raw||typeof raw.id!=='string'||!raw.review||!Array.isArray(raw.attempted))return null;
    return raw;
  }catch{return null}
}
export function dismissCameraDeleteJournal(profile,journalId){
  const j=readCameraDeleteJournal(profile);
  if(!j||j.id!==journalId)return {dismissed:false};
  if(j.pending)throw Error('Check camera catalog before dismissing an unverified deletion.');
  try{unlinkSync(journalPath(profile))}catch{/* Already gone. */}
  return {dismissed:true};
}

export function checkCameraDeleteJournal({profile,journalId,freshScene}){
  const journal=readCameraDeleteJournal(profile);
  if(!journal||(journalId&&journal.id!==journalId))return {found:false};
  const report=reconcile({state:'Recorded',review:journal.review,attempted:journal.attempted,acceptRisk:true},freshScene??undefined);
  const pending=(report.counts['Result unknown']??0)>0||(report.counts['Checking result']??0)>0;
  const updated={...journal,pending,lastReport:report};
  writeJournalAtomic(profile,updated);
  return {found:true,journalId:journal.id,pending,state:report.state,counts:report.counts,rows:report.rows};
}

// D04/D05 live execution: rechecks full consent before first command, writes durable
// intent journal before every path, rechecks remaining items mid-batch, never auto-retries.
export async function executeCameraDelete({profile,priorState,freshState,rescanMid,deleteOne,rescanFinal,onProgress}){
  const activeVolumes=priorState.scenes.filter(s=>s.evidence.summary.rows.some(r=>!r.reasons.length&&r.requested&&!/\.lrv$/i.test(r.path)));
  if(activeVolumes.length!==1)throw Error('Expected one verified camera storage volume for deletion');
  const priorVol=activeVolumes[0];
  const freshVol=freshState.scenes.find(s=>s.volume===priorVol.volume);
  if(!freshVol)return {state:'Review again',report:personalCameraReviewFromState(freshState)};

  const sim=simulateCameraReview(snapshot(priorVol.evidence),freshVol.scene,
    priorVol.evidence.summary.rows.filter(r=>!r.reasons.length&&r.requested).length,true,priorState.verifiedPins);
  if(sim.state==='Review again'){
    return {state:'Review again',report:personalCameraReviewFromState(freshState)};
  }

  const requested=sim.review.rows.filter(r=>!r.reasons.length&&r.requested&&!/\.lrv$/i.test(r.path));
  const journal={
    id:randomUUID(),
    createdAt:Date.now(),
    pending:true,
    review:sim.review,
    attempted:[],
    stoppedReason:null,
  };
  writeJournalAtomic(profile,journal);

  const byGroup=Map.groupBy(sim.review.rows,r=>r.group);
  for(let i=0;i<requested.length;i++){
    const target=requested[i];
    if(i>0&&typeof rescanMid==='function'){
      const mid=await rescanMid(requested.slice(i).map(r=>r.path));
      const midVol=mid?.scenes?.find(s=>s.volume===priorVol.volume);
      if(!midVol||!midVol.scene.complete||!midBatchStillValid(priorVol,midVol,requested.slice(i),byGroup)){
        journal.stoppedReason='Camera or archive state changed mid-batch; remaining items were not sent.';
        writeJournalAtomic(profile,journal);
        break;
      }
    }
    journal.attempted.push(target.path);
    writeJournalAtomic(profile,journal);
    onProgress?.({phase:'delete',done:i+1,total:requested.length,name:posix.basename(target.path)});
    try{
      await deleteOne(target.path);
    }catch(error){
      const report=reconcile({state:'Recorded',review:journal.review,attempted:journal.attempted,acceptRisk:true},undefined);
      journal.pending=true;
      journal.stoppedReason=error instanceof Error?error.message:String(error);
      journal.lastReport=report;
      writeJournalAtomic(profile,journal);
      return {state:'Reply lost',journalId:journal.id,pending:true,error:journal.stoppedReason,counts:report.counts,rows:report.rows};
    }
  }

  const finalScene=typeof rescanFinal==='function'?await rescanFinal(priorVol.volume):null;
  const report=reconcile({state:'Recorded',review:journal.review,attempted:journal.attempted,acceptRisk:true},finalScene??undefined);
  const pending=(report.counts['Result unknown']??0)>0||(report.counts['Checking result']??0)>0;
  journal.pending=pending;
  journal.lastReport=report;
  writeJournalAtomic(profile,journal);
  return {state:report.state,journalId:journal.id,pending,stoppedReason:journal.stoppedReason,counts:report.counts,rows:report.rows};
}

function midBatchStillValid(priorVol,midVol,remainingRequested,byGroup){
  if(midVol.evidence.archive.root!==priorVol.evidence.archive.root)return false;
  const priorIdx=new Map(priorVol.evidence.summary.rows.map((r,idx)=>[r.path,idx]));
  const midIdx=new Map(midVol.evidence.summary.rows.map((r,idx)=>[r.path,idx]));
  const midFiles=new Map(midVol.scene.files.map(f=>[f.path,f]));
  for(const req of remainingRequested){
    const members=byGroup.get(req.group)??[req];
    for(const m of members){
      const pIdx=priorIdx.get(m.path),mIdx=midIdx.get(m.path);
      if(pIdx===undefined||mIdx===undefined)return false;
      const midRow=midVol.evidence.summary.rows[mIdx];
      const midFile=midFiles.get(m.path);
      if(!midRow||!midFile||midRow.reasons.length>0)return false;
      if(midFile.version!==m.version||midFile.favorite!==m.favorite)return false;
      if(midVol.evidence.archive.files[mIdx]!==priorVol.evidence.archive.files[pIdx])return false;
    }
  }
  return true;
}

function personalCameraReviewFromState(state){
  return {
    dryRun:state.dryRun,
    queueChecked:state.queueChecked,
    root:state.root,
    rows:state.rows,
    eligible:state.eligible,
    requestedEligible:state.requestedEligible,
  };
}

if(process.argv[2]==='--stdin'){
  try{process.stdout.write(JSON.stringify(personalCameraReview(JSON.parse(readFileSync(0,'utf8')))))}
  catch(error){console.error(error.message);process.exitCode=1}
}
