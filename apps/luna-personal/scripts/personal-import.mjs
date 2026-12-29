// PERSONAL-BATCH I02/I04. diamondfsd/luna-ai-cut@44e672b (MIT),
// electron/media/resumableDownloadService.ts:120-123 skips a matching SHA-256.
// Personal also requires a destination-bound receipt and durable job identity.
// Reuse luna-import library.inspect, enqueueCamera and runCamera/claimNext for
// digest checks, exclusive publication, source pinning and fenced timeout retry.
import {existsSync,lstatSync,readdirSync} from 'node:fs';
import {networkInterfaces} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {controlledRun,queueAction,queueRunBatch,queueSnapshot,recoverDeadCameraClaims} from './personal-queue-actions.mjs';
import {cancelSelection} from './personal-queue-cancel.mjs';
import {review,decide} from './personal-partials.mjs';
import {checkDestinationDir,clearFinishedJobs,destination,ensureArchiveEnrolled,locateArchiveApply,locateArchiveReview,personalJobs} from './personal-destinations.mjs';
import {favoriteProofs} from './personal-favorite-proof.mjs';
import {findRecycledMatches,restoreFromRecycleBin} from './personal-recycle-restore.mjs';
import {saveReview} from './personal-save-review.mjs';
import {original} from '../../luna-import/src/index.mts';
import {readRegisteredPhoto} from '../../luna-import/src/camera-photo.mts';
import {cameraInterface,directory,probeInfo} from '../../luna-import/src/source.mts';
import {marker as archiveMarker} from '../../luna-import/src/archive-identity.mts';
import {openLibrary} from '../../luna-import/src/library.mts';
import {changeJob,cleanupOrphanRestores,inspectQueue,listJobs} from '../../luna-import/src/downloads-queue.mts';
import {enqueueCamera,personalDeleteCameraPaths,personalGalleryPaths,personalReadTelemetry,withPersonalCameraBatch} from '../../luna-import/src/downloads-worker.mts';
import {buildCameraReviewState,buildReconcileScene,checkCameraDeleteJournal,dismissCameraDeleteJournal,executeCameraDelete,readCameraDeleteJournal} from './personal-camera-review.mjs';
import {on} from 'node:events';
import {verificationRetry} from '../../luna-import/src/verification-retry.mts';
import {withArchiveWriter} from '../../luna-import/src/archive-writer.mts';

const DEFAULT_MEDIA='luna-internal',origin='http://192.168.42.1';
function resolveMediaKey(profile){
  if(!profile)return DEFAULT_MEDIA;
  try{
    const dbPath=join(profile,'history.sqlite');
    if(!existsSync(dbPath))return DEFAULT_MEDIA;
    const db=new DatabaseSync(dbPath,{readOnly:true});
    try{
      const row=db.prepare("SELECT media FROM receipts WHERE media LIKE '%-internal' LIMIT 1").get();
      if(typeof row?.media==='string'&&row.media)return row.media;
    }finally{db.close()}
  }catch{}
  return DEFAULT_MEDIA;
}
let emit=value=>console.log(JSON.stringify(value));
function cameraAddress(){
  const ips=Object.values(networkInterfaces()).flat().filter(i=>i?.family==='IPv4'&&!i.internal&&i.address.startsWith('192.168.42.'));
  if(ips.length!==1)throw Error('Expected one camera network interface');
  return ips[0].address;
}
const ALREADY_SAVED_STATES=new Set(['Matches receipt','Cached candidate','Present matching receipt','Found']);
function buildInspectSummary(rows,newNames,restoreNames){
  const newSet=new Set(newNames),restoreSet=new Set(restoreNames);
  let newCount=0,alreadySavedCount=0,removedCount=0,queuedCount=0,attentionCount=0;
  for(const row of rows){
    if(newSet.has(row.name))newCount++;
    else if(restoreSet.has(row.name))removedCount++;
    else if(row.queueState)queuedCount++;
    else if(ALREADY_SAVED_STATES.has(row.state))alreadySavedCount++;
    else attentionCount++;
  }
  return {cameraTotal:rows.length,newCount,alreadySavedCount,removedCount,queuedCount,attentionCount};
}
function inspectUnbound(root,names,wantSummary=false){
  const checked=checkDestinationDir(root);
  const entries=readdirSync(checked);
  const present=new Set();
  for(const leaf of entries){
    if(lstatSync(join(checked,leaf)).isSymbolicLink())throw Error('Redirected entry');
    present.add(leaf.normalize('NFKC').toLowerCase());
  }
  if(present.has(archiveMarker.toLowerCase()))throw Error('Archive history unavailable');
  const validNames=names.filter(original);
  const counts=new Map();
  for(const n of validNames){const k=n.normalize('NFKC').toLowerCase();counts.set(k,(counts.get(k)??0)+1)}
  const newNames=[];
  let alreadySavedCount=0,attentionCount=0;
  for(const n of validNames){
    const k=n.normalize('NFKC').toLowerCase();
    if(counts.get(k)!==1)attentionCount++;
    else if(present.has(k))alreadySavedCount++;
    else newNames.push(n);
  }
  const base={state:'Ready',newNames,restoreNames:[]};
  if(!wantSummary)return base;
  return {...base,summary:{cameraTotal:validNames.length,newCount:newNames.length,alreadySavedCount,removedCount:0,queuedCount:0,attentionCount}};
}
async function inspect({profile,root},names,wantSummary=false){
  const media=resolveMediaKey(profile);
  const scan=await inspectQueue(profile,{archive:root,media,catalog:{state:'ready',names:names.filter(original)}},{fastPresent:true});
  if(scan.state!=='ready')throw Error(scan.state);
  const recycleBinNames=findRecycledMatches(profile,root,media,scan.restoreCandidates);
  const base={state:'Ready',newNames:scan.inspectNew,restoreNames:scan.restoreCandidates,...(recycleBinNames.length?{recycleBinNames}:{})};
  if(!wantSummary)return base;
  return {...base,summary:buildInspectSummary(scan.rows,scan.inspectNew,scan.restoreCandidates)};
}
function createBatchControl(signal){
  let holdDepth=0;
  let stopAfterCurrent=false;
  let timer;
  let waiters=[];
  const wake=()=>{
    clearTimeout(timer);
    timer=undefined;
    const list=waiters.splice(0,waiters.length);
    for(const resolve of list)resolve();
  };
  const onAbort=()=>wake();
  signal?.addEventListener('abort',onAbort,{once:true});
  const armTimer=()=>{
    clearTimeout(timer);
    timer=setTimeout(()=>{
      holdDepth=0;
      wake();
    },8000);
    timer.unref?.();
  };
  return {
    hold(){
      holdDepth++;
      armTimer();
    },
    release(){
      if(holdDepth>0)holdDepth--;
      if(holdDepth===0)wake();
    },
    waitHold(waitSignal){
      if(holdDepth===0||signal?.aborted||waitSignal?.aborted)return Promise.resolve();
      return new Promise(resolve=>{
        let done=false;
        const finish=()=>{
          if(done)return;
          done=true;
          waitSignal?.removeEventListener('abort',finish);
          waiters=waiters.filter(fn=>fn!==finish);
          resolve();
        };
        waiters.push(finish);
        waitSignal?.addEventListener('abort',finish,{once:true});
      });
    },
    requestStop(){
      stopAfterCurrent=true;
    },
    resetStop(stopped=false){
      stopAfterCurrent=Boolean(stopped);
    },
    shouldStop(){
      return stopAfterCurrent;
    },
    dispose(){
      holdDepth=0;
      stopAfterCurrent=false;
      signal?.removeEventListener('abort',onAbort);
      wake();
    },
  };
}
function usesCameraOrigin(profile,ids,states){
  if(!Array.isArray(ids)||!ids.length)return false;
  const idSet=new Set(ids);
  const routes=new Map();
  for(const row of personalJobs(profile)){
    if(!idSet.has(row.id))continue;
    if(states&&!states.has(row.state))continue;
    const key=`${row.role}\0${row.root}`;
    try{
      if(!routes.has(key)){
        const route=destination(profile,row.root,row.role,{existingOnly:true});
        routes.set(key,new Map(listJobs(route.profile).map(j=>[route.displayId(j.id),j])));
      }
      if(routes.get(key).get(row.id)?.cameraOrigin===origin)return true;
    }catch{/* Invalid or missing destination fails normally inside the action handler. */}
  }
  return false;
}
function requestedDeleteTargets(marks,selection){
  const unchecked=new Set(selection.unchecked??[]);
  if(selection.mode==='selected'){
    const visible=new Set(selection.visible??[]);
    return (selection.selected??[]).filter(p=>visible.has(p)&&!unchecked.has(p));
  }
  return marks.filter(m=>m.favorite===false&&!unchecked.has(m.path)).map(m=>m.path);
}
async function saveBatch(route,names,restore,wantLrv=false,ownedAddress,signal,resumePaused=false,allowRestore=false,hooks){
  const {profile,root,role,displayId}=route;
  const media=resolveMediaKey(profile);
  const current=name=>listJobs(profile).findLast(j=>j.role===role&&j.root.toLowerCase()===root.toLowerCase()&&j.targetKey===name.toLowerCase());
  const existing=(name,j)=>({name,id:displayId(j.id),state:j.state==='Verified'?'Blocked':j.state,reason:j.reason});
  const attachProof=async(name,saved)=>{
    if(['Already saved','Verified'].includes(saved.state)){
      if(role==='archive'&&saved.state==='Verified')ensureArchiveEnrolled(profile,root);
      const proofs=await favoriteProofs(route,name).catch(()=>[]);
      if(proofs.length===1)saved.favoriteSource=proofs[0].proof;
    }
    return saved;
  };
  const outcomes=new Array(names.length);
  const toEnqueue=[],readyToRun=[];
  // Phase A: inspect all selected files and enqueue every eligible item upfront so
  // Downloads immediately shows the full queue, not only the single active transfer.
  for(let idx=0;idx<names.length;idx++){
    const name=names[idx];
    try{
      const job=current(name);
      if(job&&(job.name!==name||job.media!==media)){outcomes[idx]={name,state:'Conflict'};continue}
      let itemRestore=restore;
      const lib=openLibrary(profile,role,root,true);
      try{
        const state=await lib.inspect(media,name);
        if(restore){if(state!=='previously-removed')throw Error('Restore selection changed')}
        else if(state==='verified'){outcomes[idx]=await attachProof(name,{name,state:'Already saved',...lib.receipt(media,name)});continue}
        else if(state==='previously-removed'&&allowRestore&&role==='archive'){itemRestore=true}
        else if(state!=='new'){outcomes[idx]={name,state:({'previously-removed':'Previously removed',conflict:'Conflict'})[state]??'Blocked'};continue}
      }finally{lib.close()}
      const retry=!itemRestore&&job?.state==='Blocked'&&(job.reason==='Camera did not respond'||job.reason==='Camera identity unconfirmed')&&job.cameraSerial!=null;
      const verify=!itemRestore&&job&&verificationRetry(job);
      const pinned=job?.cameraOrigin===origin&&job?.media===media&&!!job?.cameraSerial;
      const resumeTransfer=!itemRestore&&resumePaused&&pinned&&job?.state==='Transfer paused'&&!!job?.resumeToken;
      const resumeQueued=resumePaused&&pinned&&job?.state==='Paused';
      if(job&&!retry&&!verify&&!resumeTransfer&&!resumeQueued&&!(itemRestore&&job.state==='Verified')){outcomes[idx]=existing(name,job);continue}
      if(!restore&&itemRestore&&(!job||job.state==='Verified')){
        const recycled=await restoreFromRecycleBin(route,media,name,signal);
        if(recycled){outcomes[idx]=await attachProof(name,recycled);continue}
      }
      const saveLrv=Boolean(wantLrv&&role==='archive'&&/\.mp4$/i.test(name));
      if(verify){
        readyToRun.push({idx,name,reserved:job,saveLrv:false,retry:false,verify:true});
      }else if(resumeTransfer){
        readyToRun.push({idx,name,reserved:job,saveLrv:false,retry:false,verify:false,resumeTransfer:true});
      }else if(resumeQueued){
        changeJob(profile,'resume',job.id);
        const resumed=current(name);
        emit({state:'Queued',name,id:displayId(job.id),role,root,bytes:0,total:resumed?.sourceBytes??job.sourceBytes??undefined,actions:['pause','cancel']});
        readyToRun.push({idx,name,reserved:resumed??{...job,state:'Queued'},saveLrv:Boolean(job.saveLrv),retry:false,verify:false});
      }else{
        toEnqueue.push({idx,name,saveLrv,retry,priorJobId:job?.id,intent:itemRestore?'Restore':'New'});
      }
    }catch(e){outcomes[idx]={name,state:'Blocked',reason:e.message}}
  }
  const localAddress=toEnqueue.length||readyToRun.length?(ownedAddress??cameraAddress()):undefined;
  const registerEnqueued=item=>{
    const reserved=current(item.name);
    if(!Number.isSafeInteger(reserved?.id)||reserved.id<=0){outcomes[item.idx]={name:item.name,state:'Blocked',reason:'Reservation unavailable'};return}
    const id=displayId(reserved.id);
    if(!item.retry&&reserved.state==='Queued'){
      emit({state:'Queued',name:item.name,id,role,root,bytes:0,total:reserved.sourceBytes??undefined,actions:['pause','cancel']});
    }
    readyToRun.push({idx:item.idx,name:item.name,reserved,saveLrv:item.saveLrv,retry:item.retry,verify:false});
  };
  for(const itemIntent of ['New','Restore']){
    for(const saveLrv of [false,true]){
      const group=toEnqueue.filter(item=>item.intent===itemIntent&&item.saveLrv===saveLrv);
      if(!group.length)continue;
      const baseReq={media,origin,archive:root,work:root,role,saveLrv,localAddress};
      try{
        await enqueueCamera(profile,{...baseReq,selected:group.map(g=>g.name)},itemIntent);
        for(const item of group)registerEnqueued(item);
      }catch(batchErr){
        if(group.length===1){
          outcomes[group[0].idx]={name:group[0].name,state:'Blocked',reason:batchErr.message};
        }else{
          for(const item of group){
            try{
              const {created}=await enqueueCamera(profile,{...baseReq,selected:[item.name]},itemIntent);
              const reserved=current(item.name);
              if(!created&&!(item.retry&&item.priorJobId===reserved?.id)){
                outcomes[item.idx]=reserved?existing(item.name,reserved):{name:item.name,state:'Blocked',reason:'Reservation unavailable'};
                continue;
              }
              registerEnqueued(item);
            }catch(e){outcomes[item.idx]={name:item.name,state:'Blocked',reason:e.message}}
          }
        }
      }
    }
  }
  // Phase B: drain queued items sequentially, honoring live pauses, cancellations, and camera loss.
  readyToRun.sort((a,b)=>a.idx-b.idx);
  for(const item of readyToRun){
    const id=displayId(item.reserved.id);
    if(hooks?.waitHold)await hooks.waitHold(signal);
    if(signal?.aborted){
      outcomes[item.idx]={name:item.name,id,state:'Queued'};
      continue;
    }
    const live=current(item.name);
    if(!live||live.id!==item.reserved.id){
      outcomes[item.idx]={name:item.name,id,state:'Cancelled'};
      continue;
    }
    if(hooks?.shouldStop?.()){
      outcomes[item.idx]={name:item.name,id,state:live.state,...(live.reason?{reason:live.reason}:{})};
      continue;
    }
    if(!item.retry&&!item.verify&&!item.resumeTransfer&&live.state==='Paused'){
      outcomes[item.idx]={name:item.name,id,state:'Paused'};
      continue;
    }
    const req={media,origin,archive:root,work:root,role,name:item.name,selected:[item.name],saveLrv:item.saveLrv,localAddress,
      jobId:item.reserved.id,retryIdentityTimeout:item.retry,retryVerification:item.verify,
      ...(item.resumeTransfer?{resume:{id:item.reserved.id,token:item.reserved.resumeToken}}:{})};
    try{
      const result=await controlledRun(profile,req,displayId,({id:runId,token,...event})=>{
        if(runId===item.reserved.id)emit({...event,name:item.name,id:displayId(runId)});
      },undefined,process,signal);
      if(result.id!==item.reserved.id)throw Error('Reservation changed');
      outcomes[item.idx]=await attachProof(item.name,{...result,name:item.name,id:displayId(result.id)});
    }catch(e){
      const after=current(item.name);
      if(after&&after.id===item.reserved.id&&after.state==='Transfer paused'){
        emit({state:'Transfer paused',name:item.name,id,role,root,bytes:after.checkpoint??0,total:after.sourceBytes??undefined,reason:after.reason,actions:['resume-transfer','cancel']});
        outcomes[item.idx]={name:item.name,id,state:'Transfer paused',reason:after.reason};
      }else{
        outcomes[item.idx]={name:item.name,state:'Blocked',reason:e.message};
      }
    }
  }
  return outcomes;
}

function probeCandidates(inventory,targetPaths){
  if(!Array.isArray(inventory)||!inventory.length||!Array.isArray(targetPaths)||!targetPaths.length)return [];
  const targets=new Set(targetPaths);
  const stemKey=p=>{
    const name=p.slice(p.lastIndexOf('/')+1),dot=name.lastIndexOf('.');
    const base=(dot>0?name.slice(0,dot):name);
    const m=/^(vid|liv|lrv)_(.+)$/i.exec(base);
    return (m?m[2]:base).toLowerCase();
  };
  const wantedStems=new Set([...targets].map(stemKey));
  return inventory.filter(p=>p.startsWith(directory)&&(targets.has(p)||wantedStems.has(stemKey(p))));
}
async function probeCameraPaths(address,inventory,targetPaths,signal){
  const probes={};
  const candidates=probeCandidates(inventory,targetPaths);
  if(!candidates.length)return probes;
  for(let i=0;i<candidates.length;i+=4){
    signal?.throwIfAborted();
    await Promise.all(candidates.slice(i,i+4).map(async p=>{
      const name=p.slice(directory.length);
      const isLrv=/\.lrv$/i.test(name),isPhoto=/\.jpe?g$/i.test(name);
      try{
        const info=await probeInfo(origin,name,signal,isPhoto?'photo':isLrv,address);
        probes[p]={size:info.size,version:info.version};
      }catch{/* Absent or unreadable file stays unprobed (empty version -> blocked/reconciled). */}
    }));
  }
  return probes;
}
async function reviewedCamera(names,address,signal){
  if(!names.length||!names.every(original)||new Set(names.map(n=>n.toLowerCase())).size!==names.length)throw Error('Invalid reviewed selection');
  signal?.throwIfAborted();
  const page=await personalGalleryPaths(address),paths=new Set(page?.paths);
  if(!page?.serial||names.some(n=>!paths.has(directory+n)))throw Error('Camera selection changed. Review again.');
  const files=new Array(names.length);
  for(let i=0;i<names.length;i+=4){
    signal?.throwIfAborted();
    const chunk=names.slice(i,i+4);
    const batchCtl=new AbortController();
    const probeSignal=signal?AbortSignal.any([signal,batchCtl.signal]):batchCtl.signal;
    const promises=chunk.map(async(name,offset)=>{
      const {size,version}=await probeInfo(origin,name,probeSignal,false,address);
      const [tag]=JSON.parse(version);
      if(typeof tag!=='string'||!/^"[\x21\x23-\x7e\x80-\xff]*"$/.test(tag))throw Error('Camera file version unavailable');
      files[i+offset]={size,version};
    });
    try{
      await Promise.all(promises);
    }catch(e){
      batchCtl.abort(e);
      await Promise.allSettled(promises);
      throw e;
    }
  }
  return {serial:page.serial,files};
}

async function execute([action,profile,role,root,...names],ownedAddress,signal,hooks){
  if(action==='list'&&profile&&!role)emit({jobs:personalJobs(profile)});
  else if(action==='camera-delete-check-offline'&&profile){
    emit(checkCameraDeleteJournal({profile,journalId:role||undefined,freshScene:null}));
  }else if(action==='camera-delete-dismiss'&&profile&&role){
    emit(dismissCameraDeleteJournal(profile,role));
  }else if(action==='favorite-index'&&profile&&root&&names.length<=1){
    emit(await favoriteProofs(destination(profile,root,role,{existingOnly:true}),names[0]));
  }else if(action==='locate-review'&&profile&&root&&names.length===1){
    emit(await locateArchiveReview(profile,root,names[0],signal));
  }else if(action==='locate-apply'&&profile&&root&&names.length===2){
    emit(await locateArchiveApply(profile,root,names[0],names[1],signal));
  }else if(action==='queue-list'&&profile&&!role){
    recoverDeadCameraClaims(profile);
    const jobs=queueSnapshot(profile);
    for(const row of jobs)if(row.state==='Transfer paused'&&row.reason?.startsWith('Resume refused:')){
      try{await cancelSelection(profile,[row.id],undefined,true);row.actions.push('start-over')}catch{/* Unproven checkpoint stays paused. */}
    }
    emit({jobs});
  }
  else if(action==='restart-review')emit(await cancelSelection(profile,JSON.parse(role),undefined,true));
  else if(action==='restart-apply'){
    const review=JSON.parse(role),ids=review.items.map(i=>i.id);
    const row=personalJobs(profile).find(j=>j.id===ids[0]);if(!row)throw Error('Queue selection changed. Review again.');
    const route=destination(profile,row.root,'archive',{existingOnly:true});
    emit(await withArchiveWriter(route.profile,async()=>{
      await cancelSelection(profile,ids,review,true);return queueAction(profile,'run',ids,emit);
    }));
  }
  else if(action==='partial-review'&&profile&&!role)emit(await review(profile));
  else if(action==='partial-apply'&&profile&&root&&!names.length)emit(await decide(profile,role,JSON.parse(root),cameraAddress));
  else if(action==='cleanup-orphans'&&profile&&!role){
    try{recoverDeadCameraClaims(profile)}catch{/* Profile may not have destinations.sqlite yet */}
    emit(await cleanupOrphanRestores(profile));
  }
  else if(action==='queue-clear-finished'&&profile&&!role)emit(clearFinishedJobs(profile));
  else if(action==='queue-cancel-review'&&profile&&root===undefined)emit(await cancelSelection(profile,JSON.parse(role)));
  else if(action==='queue-cancel-apply'&&profile&&root===undefined){
    const review=JSON.parse(role);emit(await cancelSelection(profile,review.items.map(item=>item.id),review));
  }
  else if(action==='queue-run-batch'&&profile&&!names.length&&root===undefined){
    recoverDeadCameraClaims(profile);
    const ids=JSON.parse(role);
    if(ownedAddress){
      emit(await queueRunBatch(profile,ids,emit,ownedAddress,signal,hooks));
    }else if(usesCameraOrigin(profile,ids,new Set(['Queued','Transfer paused']))){
      const addr=cameraAddress();
      const batchCtl=new AbortController();
      const batchSignal=signal?AbortSignal.any([signal,batchCtl.signal]):batchCtl.signal;
      emit(await withPersonalCameraBatch(
        ()=>queueRunBatch(profile,ids,emit,addr,batchSignal,hooks),
        ()=>batchCtl.abort(Error('Camera disconnected')),
        batchSignal,
      ));
    }else{
      emit(await queueRunBatch(profile,ids,emit,undefined,signal,hooks));
    }
  }
  else if(action==='queue-action'&&profile&&!names.length){
    const ids=JSON.parse(root);
    if(role==='retry'&&!ownedAddress&&usesCameraOrigin(profile,ids)){
      const addr=cameraAddress();
      const batchCtl=new AbortController();
      const batchSignal=signal?AbortSignal.any([signal,batchCtl.signal]):batchCtl.signal;
      emit(await withPersonalCameraBatch(
        ()=>queueAction(profile,role,ids,emit,addr,batchSignal),
        ()=>batchCtl.abort(Error('Camera disconnected')),
        batchSignal,
      ));
    }else{
      emit(await queueAction(profile,role,ids,emit,ownedAddress,signal));
    }
  }
  else if(['save-review','save-confirm'].includes(action)&&role==='archive'){
    recoverDeadCameraClaims(profile);
    const current=names[0]==='--current-camera';if(current)names.shift();
    const wantLrv=names[0]==='--save-lrv';if(wantLrv)names.shift();
    const resumePaused=names[0]==='--resume-paused';if(resumePaused)names.shift();
    const inspect=action==='save-review';
    const [pin,subset,...reviewed]=inspect?[]:names,selection=inspect?names:reviewed;
    const check=async address=>{
      const source=current?await reviewedCamera(selection,address,signal):undefined;
      const reviewRoute=destination(profile,root,role,{existingOnly:true,allowUnbound:true});
      const review=await saveReview(profile,root,selection,resolveMediaKey(reviewRoute?.profile),source,signal);
      signal?.throwIfAborted();
      if(inspect)return emit(review);
      if(review.pin!==pin)return emit({stale:true});
      const allowed=new Set(review.rows.filter(r=>r.state==='Eligible'||(resumePaused&&r.resumable)||r.restorable).map(r=>r.name));
      const chosen=JSON.parse(subset);
      if(!Array.isArray(chosen)||chosen.some(n=>!allowed.delete(n)))throw Error('Invalid reviewed selection');
      if(!chosen.length)return emit({results:[]});
      return execute(['save',profile,role,root,...(wantLrv?['--save-lrv']:[]),...(resumePaused?['--resume-paused']:[]),...chosen],address,signal,hooks);
    };
    if(current&&!ownedAddress)return withPersonalCameraBatch(()=>check(cameraAddress()),()=>{});
    return check(ownedAddress);
  }
  else if(action==='inspect'&&role==='archive'&&root){
    try{
      const wantSummary=names[0]==='--summary';if(wantSummary)names.shift();
      const route=destination(profile,root,role,{existingOnly:true,allowUnbound:true});
      emit(route?await inspect(route,names,wantSummary):inspectUnbound(root,names,wantSummary));
    }catch{emit({state:'Unavailable',newNames:[],restoreNames:[]})}
  }else if((action==='save'&&['archive','work'].includes(role)||['restore','new'].includes(action)&&role==='archive')&&root){
    if(action==='save')recoverDeadCameraClaims(profile);
    const wantLrv=names[0]==='--save-lrv';if(wantLrv)names.shift();
    const resumePaused=names[0]==='--resume-paused';if(resumePaused)names.shift();
    if(names.some(n=>!original(n))||new Set(names.map(n=>n.toLowerCase())).size!==names.length)throw Error('Expected distinct camera originals');
    let route=null;
    if(names.length){
      if(action==='new'){
        const existing=destination(profile,root,role,{existingOnly:true,allowUnbound:true});
        if(existing){
          route=existing;
        }else{
          const checked=checkDestinationDir(root);
          if(existsSync(join(checked,archiveMarker)))throw Error('Archive history unavailable');
          route=destination(profile,root,role,{existingOnly:false});
        }
      }else{
        route=destination(profile,root,role,{existingOnly:action!=='save'});
      }
    }
    if(names.length&&action!=='save'){
      const scan=await inspect(route,names),allowed=action==='restore'?scan.restoreNames:scan.newNames;
      if(names.some(n=>!allowed.includes(n)))throw Error('Selection no longer eligible');
    }
    let results=[];
    if(action==='restore'&&names.length){
      const media=resolveMediaKey(route.profile);
      results=new Array(names.length);
      const fallback=[];
      for(let i=0;i<names.length;i++){
        const name=names[i];
        const restored=await restoreFromRecycleBin(route,media,name,signal);
        if(restored){
          ensureArchiveEnrolled(route.profile,route.root);
          const proofs=await favoriteProofs(route,name).catch(()=>[]);
          if(proofs.length===1)restored.favoriteSource=proofs[0].proof;
          results[i]=restored;
        }else{
          fallback.push({i,name});
        }
      }
      if(fallback.length){
        const run=async()=>{
          const batch=await saveBatch(route,fallback.map(f=>f.name),true,wantLrv,ownedAddress,signal,resumePaused,false,hooks);
          for(let j=0;j<fallback.length;j++)results[fallback[j].i]=batch[j];
        };
        if(ownedAddress)await run();else await withPersonalCameraBatch(run);
      }
    }else{
      const allowRestore=action==='save'&&role==='archive';
      const run=async()=>{results=names.length?await saveBatch(route,names,action==='restore',wantLrv,ownedAddress,signal,resumePaused,allowRestore,hooks):[]};
      if(ownedAddress)await run();else await withPersonalCameraBatch(run);
    }
    emit(names.length===1?results[0]:{results});
  }else throw Error('Expected list, inspect, new, restore or save');
}
async function serve(address){
  if(!process.send)throw Error('Private IPC required');
  const end=new AbortController();process.once('disconnect',()=>end.abort());
  const batchControl=createBatchControl(end.signal);
  const batchHooks={waitHold:waitSignal=>batchControl.waitHold(waitSignal),shouldStop:()=>batchControl.shouldStop()};
  let activeOp=null;
  let activeOpId='';
  const cancelledOps=new Set();
  const stoppedOps=new Set();
  const onControl=msg=>{
    if(msg?.type==='stop'){
      batchControl.dispose();
      activeOp?.controller.abort(Error('aborted'));
      end.abort();
    }else if(msg?.type==='hold-queue'){
      batchControl.hold();
    }else if(msg?.type==='release-hold'){
      batchControl.release();
    }else if(msg?.type==='stop-after-current'){
      if(typeof msg.opId==='string'&&msg.opId){
        if(activeOpId===msg.opId)batchControl.requestStop();
        else{
          if(stoppedOps.size>=64)stoppedOps.delete(stoppedOps.values().next().value);
          stoppedOps.add(msg.opId);
        }
      }else{
        batchControl.requestStop();
      }
    }else if(msg?.type==='cancel-op'&&typeof msg.opId==='string'&&msg.opId){
      if(activeOp?.opId===msg.opId&&activeOp.cancellable){
        activeOp.controller.abort(Error('Review cancelled'));
      }else{
        if(cancelledOps.size>64)cancelledOps.clear();
        cancelledOps.add(msg.opId);
      }
    }
  };
  process.on('message',onControl);
  const emitDeleteProgress=ev=>{if(process.connected)process.send({type:'camera-delete-progress',...ev})};
  let opInFlight=false;
  let pendingLost=false;
  await withPersonalCameraBatch(async()=>{
    for await(const [msg] of on(process,'message',{signal:end.signal})){
      if(msg.type==='stop')break;
      if(msg.type!=='operation')continue;
      const opId=typeof msg.opId==='string'?msg.opId:undefined;
      if(opId&&cancelledOps.delete(opId)){
        stoppedOps.delete(opId);
        if(process.connected)process.send({type:'done',opId,error:'Review cancelled'});
        continue;
      }
      activeOpId=opId??'';
      batchControl.resetStop(Boolean(opId&&stoppedOps.delete(opId)));
      let result;emit=value=>{result=value;if(process.connected)process.send({type:'progress',value})};
      let opCtl=null;
      if(msg.args[0]==='save-review'){
        opCtl=new AbortController();
        activeOp={opId:opId??'',cancellable:true,controller:opCtl};
      }
      opInFlight=true;
      try{if(msg.args[0]==='gallery'){
          const page=await personalGalleryPaths(address);if(!page)throw Error('Camera catalog unavailable');result={...page,complete:true};
        }
         else if(msg.args[0]==='viewer-photo'){
           const name=msg.args[1],page=await personalGalleryPaths(address);
           if(!page?.paths.includes('/storage_internal/DCIM/Camera01/'+name))throw Error('Photo not found on camera');
           const info=await cameraInterface.run(address,()=>probeInfo(origin,name,end.signal,'photo'));
           if(info.probeStatus!==206||!/^"[^"\r\n]+"$/.test(JSON.parse(info.version)[0]))throw Error('versioned range reads unavailable');
           if(info.size>4*1024*1024||/^LIV_/i.test(name)){
             result={streamed:true,size:info.size,name};
           }else{
             result=(await cameraInterface.run(address,()=>readRegisteredPhoto(origin,name,end.signal))).toString('base64');
           }
         }
         else if(msg.args[0]==='camera-review'){
           const [,profile,root,revStr,reqJson]=msg.args,{marks,selection}=JSON.parse(reqJson),revision=Number(revStr);
           const page=await personalGalleryPaths(address);if(!page?.serial)throw Error('Camera catalog unavailable');
           const targets=requestedDeleteTargets(marks,selection);
           const probes=await probeCameraPaths(address,page.paths,targets,end.signal);
           const state=buildCameraReviewState({profile,root:root||undefined,serial:page.serial,revision,inventory:page.paths,marks,selection,probes,cascadeProven:true,allowUnsavedManual:selection.mode!=='synced',onProgress:emitDeleteProgress});
           result={report:{dryRun:state.dryRun,queueChecked:state.queueChecked,root:state.root,rows:state.rows,eligible:state.eligible,requestedEligible:state.requestedEligible},state,serial:page.serial};
         }
         else if(msg.args[0]==='camera-delete-apply'){
           const [,profile,root,revStr,payloadJson]=msg.args,{marks,selection,priorState}=JSON.parse(payloadJson);
           let rev=Number(revStr);
           const cachedPins={...(priorState?.verifiedPins??{})};
           const priorProbes={...(priorState?.probes??{})};
           const scan=async(targetPaths,presentOnly=false,singleTargetOnly=false)=>{
             const page=await personalGalleryPaths(address);if(!page?.serial)throw Error('Camera catalog unavailable');
             const probeTargets=singleTargetOnly?targetPaths.slice(0,1):targetPaths;
             const attempted=probeCandidates(page.paths,probeTargets);
             const freshProbes=await probeCameraPaths(address,page.paths,probeTargets,end.signal);
             let probes=freshProbes;
             if(singleTargetOnly){
               const present=new Set(page.paths);
               probes={};
               for(const [k,v] of Object.entries(priorProbes))if(present.has(k))probes[k]=v;
               for(const k of attempted)delete probes[k];
               Object.assign(probes,freshProbes);
             }else{
               for(const k of attempted)delete priorProbes[k];
               Object.assign(priorProbes,freshProbes);
             }
             const next=buildCameraReviewState({
               profile,root:root||undefined,serial:page.serial,revision:rev++,
               inventory:page.paths,marks,selection,probes,cascadeProven:true,presentOnly,
               allowUnsavedManual:selection.mode!=='synced',cachedPins,
             });
             Object.assign(cachedPins,next.verifiedPins);
             return next;
           };
           const initialTargets=requestedDeleteTargets(marks,selection);
           const freshState=await scan(initialTargets,false,false);
           const exec=await executeCameraDelete({
             profile,priorState,freshState,
             rescanMid:rem=>scan(rem,true,true),
             deleteOne:p=>personalDeleteCameraPaths(address,[p]),
             onProgress:emitDeleteProgress,
             rescanFinal:async volume=>{
               try{
                 const page=await personalGalleryPaths(address);if(!page?.serial)return null;
                 const remainingRows=priorState.scenes.flatMap(s=>s.evidence.summary.rows.map(r=>r.path)).filter(p=>page.paths.includes(p));
                 const probes=remainingRows.length?await probeCameraPaths(address,page.paths,remainingRows,end.signal):{};
                 return buildReconcileScene({serial:page.serial,revision:rev++,inventory:page.paths,probes,volume});
               }catch{return null}
             },
           });
           result=exec.state==='Review again'?{...exec,stateSnapshot:freshState}:exec;
         }
         else if(msg.args[0]==='camera-delete-check'){
           const [,profile,,journalId]=msg.args;
           const journal=readCameraDeleteJournal(profile);
           if(!journal||(journalId&&journal.id!==journalId)){result={found:false}}
           else{
             let freshScene=null;
             try{
               const page=await personalGalleryPaths(address);
               if(page?.serial){
                 const paths=journal.review.rows.map(r=>r.path);
                 const probes=await probeCameraPaths(address,page.paths,paths,end.signal);
                 freshScene=buildReconcileScene({
                   serial:page.serial,revision:journal.review.revision+1,
                   inventory:page.paths,probes,volume:journal.review.media,
                 });
               }
             }catch{/* Camera offline or incomplete -> reconcile reports Result unknown without retrying. */}
             result=checkCameraDeleteJournal({profile,journalId:journalId||undefined,freshScene});
           }
         }
         else if(msg.args[0]==='telemetry'){
           result=await personalReadTelemetry(address);
         }
         else await execute(msg.args,address,opCtl?AbortSignal.any([end.signal,opCtl.signal]):end.signal,batchHooks);
        if(process.connected)process.send({type:'done',...(opId?{opId}:{}),result});
      }catch(e){if(process.connected)process.send({type:'done',...(opId?{opId}:{}),error:e.message})}
      finally{
        opInFlight=false;
        activeOpId='';
        batchControl.resetStop(false);
        if(opCtl&&activeOp?.controller===opCtl)activeOp=null;
        if(opId){cancelledOps.delete(opId);stoppedOps.delete(opId)}
        if(pendingLost){
          pendingLost=false;
          if(process.connected)process.send({type:'lost'});
        }
      }
    }
  },()=>{
    end.abort();
    if(opInFlight)pendingLost=true;
    else if(process.connected)process.send({type:'lost'});
  },end.signal,battery=>{if(process.connected)process.send({type:'telemetry',battery})}).catch(e=>{if(!end.signal.aborted)throw e});
  process.off('message',onControl);
  batchControl.dispose();
  if(process.connected)process.disconnect();
}
try{
  const args=process.argv.slice(2);
  if(args[0]==='file-owner')await serve(args[1]);
  else{
    const batchControl=createBatchControl();
    const onControl=msg=>{
      if(msg?.type==='hold-queue')batchControl.hold();
      else if(msg?.type==='release-hold')batchControl.release();
      else if(msg?.type==='stop-after-current')batchControl.requestStop();
    };
    const attached=Boolean(process.connected);
    if(attached)process.on('message',onControl);
    try{
      await execute(args,undefined,undefined,{waitHold:waitSignal=>batchControl.waitHold(waitSignal),shouldStop:()=>batchControl.shouldStop()});
    }finally{
      if(attached)process.off('message',onControl);
      batchControl.dispose();
    }
  }
}catch(e){console.error(e.message);process.exitCode=1}
