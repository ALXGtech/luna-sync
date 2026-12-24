// Q02/Q03. diamondfsd/luna-ai-cut@44e672b (MIT), electron/media/
// resumableDownloadService.ts:147-186: abortable reads and checked range resume.
// Personal adds destination-scoped bulk edits and a private live-worker control.
import {randomUUID} from 'node:crypto';
import {hostname} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {cancelCandidate,cancelSelection} from './personal-queue-cancel.mjs';
import {recheckSpace,shortage} from './personal-queue-space.mjs';
import {destination,ensureArchiveEnrolled,personalJobs} from './personal-destinations.mjs';
import {acquireArchiveLock} from '../../luna-import/src/archive-lock.mts';
import {changeJobs,listJobs,openQueue} from '../../luna-import/src/downloads-queue.mts';
import {enqueueCamera,runCamera} from '../../luna-import/src/downloads-worker.mts';
import {historyPath} from '../../luna-import/src/library.mts';
import {probeInfo} from '../../luna-import/src/source.mts';
import {verificationRetry} from '../../luna-import/src/verification-retry.mts';

// Only the worker sees its current phase and token. A pause acknowledgement
// means parkTransfer has committed, not merely that an IPC message arrived.
export async function controlledRun(profile,req,displayId,phase,run=runCamera,channel=process,signal){
  const id=displayId(req.jobId);let live,pending;
  const send=msg=>{if(channel.connected)channel.send(msg)};
  const controls={signal,phase(event){
    live=event.canPause&&event.state==='Transferring'?event.token:null;
    send({type:'capability',id,token:live});phase(event);
  }};
  function message(msg){
    if(msg?.type!=='pause')return;
    if(msg.id!==id||!live||msg.token!==live||pending||!controls.pause){send({type:'pause-result',token:msg.token,ok:false});return}
    pending=live;controls.pause(req.jobId,live);
  }
  channel.on('message',message);
  try{
    const result=await run(profile,req,controls);
    if(pending){send({type:'pause-result',token:pending,ok:result.id===req.jobId&&(result.state==='Transfer paused'||result.state==='Paused')});pending=null}
    return result;
  }finally{
    if(pending)send({type:'pause-result',token:pending,ok:false});
    send({type:'capability',id,token:null});channel.off('message',message);
  }
}

function bulk(groups,action){
  if(groups.size===1){const [[profile,ids]]=groups;return changeJobs(profile,{action,ids})}
  // One rollback-journal transaction, including selections spanning slots.
  const releases=[];let db,changed=0;
  try{
    for(const [profile] of groups)releases.push(acquireArchiveLock(profile,'mutation'));
    const updates=[];
    for(const [profile,ids] of groups){
      const checked=openQueue(profile,'update');if(!checked)throw Error('Missing queue');
      const schema=db?`slot${updates.length}`:'main';
      if(!db)db=checked;else{checked.close();db.prepare(`ATTACH DATABASE ? AS ${schema}`).run(join(profile,'downloads.sqlite'))}
      if(db.prepare(`PRAGMA ${schema}.journal_mode`).get().journal_mode!=='delete')throw Error('Unsupported queue journal');
      updates.push([schema,ids]);
    }
    db.exec('BEGIN IMMEDIATE');
    const pause=action==='pause';
    for(const [schema,ids] of updates){
      const update=db.prepare(`UPDATE ${schema}.jobs SET state=? WHERE id=? AND state=?`);
      for(const id of ids){if(update.run(pause?'Paused':'Queued',id,pause?'Queued':'Paused').changes!==1)throw Error('Queue selection changed');changed++}
    }
    db.exec('COMMIT');return {changed};
  }finally{try{db?.close()}finally{for(const release of releases.reverse())release()}}
}

const pinnedCamera=job=>job?.cameraOrigin==='http://192.168.42.1'&&typeof job.media==='string'&&job.media.endsWith('-internal')&&!!job.cameraSerial;
const missingSourceReason=reason=>/Media not found on camera \(HTTP 404\)|selection missing from catalog|Target no longer available|^Source missing$/i.test(String(reason??''));
const retryableFailure=job=>['Indeterminate','Blocked'].includes(job?.state)&&job.reason!=='Cleanup pending'&&!shortage(job)&&!missingSourceReason(job.reason)&&pinnedCamera(job);

function isPidDead(pid){
  if(typeof pid!=='number'||!Number.isSafeInteger(pid)||pid<=0)return false;
  try{process.kill(pid,0);return false}
  catch(e){return e?.code==='ESRCH'}
}

function readArchiveCheckpoint(profile,root,name){
  try{
    const db=new DatabaseSync(historyPath(profile),{readOnly:true});
    try{
      db.exec('PRAGMA busy_timeout=5000');
      const hasReceipt=!!db.prepare("SELECT 1 FROM receipts WHERE role='archive' AND name=?").get(name);
      if(hasReceipt)return {hasReceipt:true,offset:null};
      if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='partials'").get())return {hasReceipt:false,offset:null};
      const row=db.prepare('SELECT checkpoint FROM partials WHERE target=?').get(join(root,name).toLowerCase());
      const parsed=row?JSON.parse(String(row.checkpoint)):null;
      return {hasReceipt:false,offset:Number.isSafeInteger(parsed?.offset)?parsed.offset:null};
    }finally{db.close()}
  }catch{return {hasReceipt:false,offset:null}}
}

// Recover camera downloads left in Claimed when a previous app/worker process exited
// unexpectedly. Only touches rows whose ownerPid on this host is provably dead (ESRCH).
export function recoverDeadCameraClaims(base){
  const host=hostname();
  const rows=personalJobs(base).filter(r=>r.state==='Claimed');
  if(!rows.length)return 0;
  const bySlot=new Map();
  for(const row of rows){
    const [slot]=typeof row.id==='number'?['',row.id]:row.id.split(':');
    const slotProfile=slot?join(base,'destinations',slot):base;
    if(!bySlot.has(slotProfile))bySlot.set(slotProfile,true);
  }
  let recovered=0;
  for(const slotProfile of bySlot.keys()){
    let dead=[];
    try{
      const ro=openQueue(slotProfile,'read');
      if(!ro)continue;
      try{
        if(!ro.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='runs'").get())continue;
        const cols=new Set(ro.prepare('PRAGMA table_info(runs)').all().map(c=>c.name));
        if(!cols.has('ownerPid')||!cols.has('ownerHost')||!cols.has('checkpoint'))continue;
        const candidates=ro.prepare(`SELECT j.id,j.role,j.root,j.name,j.intent,j.cameraOrigin,j.sourceBytes,r.token,r.ownerPid,r.ownerHost,r.workPart
          FROM jobs j JOIN runs r USING(id)
          WHERE r.status='Claimed' AND r.checkpoint IS NULL AND j.cameraOrigin IS NOT NULL AND r.ownerHost=? AND r.ownerPid IS NOT NULL`).all(host);
        dead=candidates.filter(c=>isPidDead(c.ownerPid));
      }finally{ro.close()}
    }catch{continue}
    if(!dead.length)continue;
    let release;
    try{release=acquireArchiveLock(slotProfile,'mutation')}catch{continue}
    try{
      const db=openQueue(slotProfile,'update');
      if(!db)continue;
      try{
        db.exec('BEGIN IMMEDIATE');
        for(const item of dead){
          const live=db.prepare("SELECT token,ownerPid,ownerHost,checkpoint,workPart FROM runs WHERE id=? AND status='Claimed' AND checkpoint IS NULL").get(item.id);
          if(!live||live.token!==item.token||live.ownerHost!==host||!isPidDead(live.ownerPid))continue;
          const canPark=item.role==='archive'&&item.intent==='New'&&live.workPart==null;
          const cp=canPark?readArchiveCheckpoint(slotProfile,String(item.root),String(item.name)):{hasReceipt:false,offset:null};
          if(canPark&&!cp.hasReceipt&&cp.offset>0&&(item.sourceBytes==null||cp.offset<item.sourceBytes)){
            db.prepare("UPDATE runs SET checkpoint=?,reason='App closed during transfer',token=?,ownerPid=NULL,ownerHost=NULL WHERE id=? AND token=? AND status='Claimed' AND checkpoint IS NULL")
              .run(cp.offset,randomUUID(),item.id,item.token);
          }else{
            db.prepare("UPDATE runs SET status='Indeterminate',reason='Transfer interrupted when app closed',ownerPid=NULL,ownerHost=NULL WHERE id=? AND token=? AND status='Claimed' AND checkpoint IS NULL")
              .run(item.id,item.token);
          }
          recovered++;
        }
        db.exec('COMMIT');
      }finally{db.close()}
    }catch{/* Never fail queue listing if lock or DB is busy. */}
    finally{release()}
  }
  return recovered;
}

export function queueSnapshot(base){
  const profiles=new Map();
  return personalJobs(base).map(row=>{
    // displayId came from the validated history catalog, never from IPC.
    const [slot,id]=typeof row.id==='number'?['',row.id]:row.id.split(':');
    if(!profiles.has(slot))profiles.set(slot,new Map(listJobs(slot?join(base,'destinations',slot):base).map(job=>[job.id,job])));
    const job=profiles.get(slot).get(Number(id)),actions=[];
    if(job?.state===row.state){
      if(row.state==='Queued'){actions.push('pause');if(pinnedCamera(job))actions.push('run')}
      if(row.state==='Paused')actions.push('resume');
      if(row.state==='Transfer paused'&&pinnedCamera(job)&&job.resumeToken)actions.push('resume-transfer');
      if(retryableFailure(job))actions.push('retry');
      if(cancelCandidate(job))actions.push('cancel');
      if(shortage(job)){
        try{recheckSpace(base,row);actions.push('recheck-space')}catch{/* Unproven checkpoint: omit this action. */}
      }
    }
    return {...row,actions};
  });
}

export async function queueAction(base,action,ids,emit,localAddress,signal){
  if(action==='recheck-space'){
    if(!Array.isArray(ids)||ids.length!==1)throw Error('Select one transfer');
    return recheckSpace(base,personalJobs(base).find(row=>row.id===ids[0]));
  }
  if(!['pause','resume','resume-transfer','run','retry'].includes(action)||!Array.isArray(ids)||!ids.length||new Set(ids).size!==ids.length)throw Error('Invalid queue action');
  const single=action==='resume-transfer'||action==='run'||action==='retry';
  if(single&&ids.length!==1)throw Error('Select one transfer');
  const expected={pause:'Queued',resume:'Paused',run:'Queued','resume-transfer':'Transfer paused'}[action];
  const jobs=new Map(personalJobs(base).map(row=>[row.id,row])),groups=new Map(),routes=new Map();let transfer;
  for(const id of ids){
    const row=jobs.get(id);if(!row||(action==='retry'?!['Indeterminate','Blocked'].includes(row.state):row.state!==expected))throw Error('Queue selection changed');
    if(!routes.has(row.root)){
      const route=destination(base,row.root,row.role,{existingOnly:true});
      routes.set(row.root,{route,byId:new Map(listJobs(route.profile).map(job=>[route.displayId(job.id),job]))});
    }
    const {route,byId}=routes.get(row.root),job=byId.get(id);
    if(!job||(action==='retry'?!retryableFailure(job):job.state!==expected))throw Error('Queue selection changed');
    if(!groups.has(route.profile))groups.set(route.profile,[]);groups.get(route.profile).push(job.id);
    if(single)transfer={route,job};
  }
  if(!single)return bulk(groups,action);
  const {route,job}=transfer;
  if(!pinnedCamera(job)||action==='resume-transfer'&&!job.resumeToken)throw Error('Camera identity unavailable');
  if(action==='retry'){
    if(verificationRetry(job)){
      const req={origin:job.cameraOrigin,media:job.media,archive:route.root,work:route.root,role:route.role,name:job.name,jobId:job.id,retryVerification:true,...(localAddress?{localAddress}:{})};
      const result=await controlledRun(route.profile,req,route.displayId,({token,id,...event})=>emit({...event,id:route.displayId(id),name:job.name}),runCamera,process,signal);
      if(route.role==='archive'&&result.state==='Verified')ensureArchiveEnrolled(route.profile,route.root);
      return {...result,id:ids[0],name:job.name};
    }
    if(job.state==='Blocked'&&job.intent==='New'&&job.bytes==null&&(job.reason==='Camera did not respond'||job.reason==='Camera identity unconfirmed')){
      const req={origin:job.cameraOrigin,media:job.media,archive:route.root,work:route.root,role:route.role,name:job.name,jobId:job.id,retryIdentityTimeout:true,...(localAddress?{localAddress}:{})};
      const result=await controlledRun(route.profile,req,route.displayId,({token,id,...event})=>emit({...event,id:route.displayId(id),name:job.name}),runCamera,process,signal);
      if(route.role==='archive'&&result.state==='Verified')ensureArchiveEnrolled(route.profile,route.root);
      return {...result,id:ids[0],name:job.name};
    }
    // Verify the original is still reachable on camera BEFORE removing the failed row.
    await probeInfo(job.cameraOrigin,job.name,undefined,false,localAddress);
    const review=await cancelSelection(base,[ids[0]]);
    if(!review.items[0]?.eligible)throw Error(review.items[0]?.reason||'Could not clear previous failed transfer');
    await cancelSelection(base,[ids[0]],review);
    await enqueueCamera(route.profile,{media:job.media,origin:job.cameraOrigin,archive:route.root,work:route.root,role:route.role,selected:[job.name],saveLrv:Boolean(job.saveLrv),...(localAddress?{localAddress}:{})},job.intent==='Restore'?'Restore':'New');
    const fresh=listJobs(route.profile).findLast(j=>j.role===route.role&&j.root.toLowerCase()===route.root.toLowerCase()&&j.targetKey===job.targetKey&&j.state==='Queued');
    if(!fresh)throw Error('Could not re-queue transfer');
    const freshId=route.displayId(fresh.id);
    emit({state:'Queued',name:job.name,id:freshId,role:route.role,root:route.root,bytes:0,total:fresh.sourceBytes??undefined,actions:['pause','cancel']});
    const req={origin:job.cameraOrigin,media:job.media,archive:route.root,work:route.root,role:route.role,name:job.name,jobId:fresh.id,saveLrv:Boolean(job.saveLrv),...(localAddress?{localAddress}:{})};
    const result=await controlledRun(route.profile,req,route.displayId,({token,id,...event})=>emit({...event,id:route.displayId(id),name:job.name}),runCamera,process,signal);
    if(route.role==='archive'&&result.state==='Verified')ensureArchiveEnrolled(route.profile,route.root);
    return {...result,id:freshId,name:job.name};
  }
  const req={origin:job.cameraOrigin,media:job.media,archive:route.root,work:route.root,role:route.role,name:job.name,jobId:job.id,
    ...(localAddress?{localAddress}:{}),
    ...(action==='resume-transfer'?{resume:{id:job.id,token:job.resumeToken}}:{})};
  const result=await controlledRun(route.profile,req,route.displayId,({token,id,...event})=>emit({...event,id:route.displayId(id),name:job.name}),runCamera,process,signal);
  if(result.id!==job.id)throw Error('Queue selection changed');
  if(route.role==='archive'&&result.state==='Verified')ensureArchiveEnrolled(route.profile,route.root);
  return {...result,id:ids[0],name:job.name};
}

export async function queueRunBatch(base,ids,emit,localAddress,signal,hooks){
  if(!Array.isArray(ids)||!ids.length||new Set(ids).size!==ids.length)throw Error('Invalid queue action');
  const results=[];
  for(const id of ids){
    if(signal?.aborted||hooks?.shouldStop?.())break;
    if(hooks?.waitHold)await hooks.waitHold(signal);
    if(signal?.aborted||hooks?.shouldStop?.())break;
    const row=personalJobs(base).find(r=>r.id===id);
    if(!row){results.push({id,state:'Cancelled'});continue}
    if(row.state==='Paused'){results.push({id,name:row.name,state:'Paused'});continue}
    if(row.state==='Verified'){results.push({id,name:row.name,state:'Verified'});continue}
    if(row.state!=='Queued'&&row.state!=='Transfer paused'){
      results.push({id,name:row.name,state:row.state,...(row.reason?{reason:row.reason}:{})});
      continue;
    }
    const route=destination(base,row.root,row.role,{existingOnly:true});
    const job=listJobs(route.profile).find(j=>route.displayId(j.id)===id);
    if(!job||job.state!==row.state)throw Error('Queue selection changed');
    if(!pinnedCamera(job)||job.state==='Transfer paused'&&!job.resumeToken)throw Error('Camera identity unavailable');
    const req={origin:job.cameraOrigin,media:job.media,archive:route.root,work:route.root,role:route.role,name:job.name,jobId:job.id,saveLrv:Boolean(job.saveLrv),
      ...(localAddress?{localAddress}:{}),
      ...(job.state==='Transfer paused'?{resume:{id:job.id,token:job.resumeToken}}:{})};
    try{
      const result=await controlledRun(route.profile,req,route.displayId,({token,id:runId,...event})=>emit({...event,id:route.displayId(runId),name:job.name}),runCamera,process,signal);
      if(result.id!==job.id)throw Error('Queue selection changed');
      if(route.role==='archive'&&result.state==='Verified')ensureArchiveEnrolled(route.profile,route.root);
      if(result.state==='Verified'){
        emit({state:'Verified',name:job.name,id,role:route.role,root:route.root,bytes:result.bytes,total:result.bytes,sha256:result.sha256,actions:[]});
      }else if(result.state==='Transfer paused'){
        emit({state:'Transfer paused',name:job.name,id,role:route.role,root:route.root,bytes:result.checkpoint??0,total:job.sourceBytes??undefined,actions:['resume-transfer','cancel']});
      }else if(result.state==='Paused'){
        emit({state:'Paused',name:job.name,id,role:route.role,root:route.root,bytes:0,total:job.sourceBytes??undefined,actions:['resume','cancel']});
      }
      results.push({...result,id,name:job.name});
    }catch(e){
      const msg=e instanceof Error?e.message:String(e);
      const after=listJobs(route.profile).find(j=>j.id===job.id);
      if(!after){
        results.push({id,name:job.name,state:'Cancelled'});
      }else if(after.state==='Transfer paused'){
        emit({state:'Transfer paused',name:job.name,id,role:route.role,root:route.root,bytes:after.checkpoint??0,total:after.sourceBytes??undefined,reason:after.reason,actions:['resume-transfer','cancel']});
        results.push({id,name:job.name,state:'Transfer paused',reason:after.reason});
      }else if(after.state==='Paused'){
        emit({state:'Paused',name:job.name,id,role:route.role,root:route.root,bytes:0,total:after.sourceBytes??undefined,actions:['resume','cancel']});
        results.push({id,name:job.name,state:'Paused'});
      }else{
        const actions=queueSnapshot(base).find(r=>r.id===id)?.actions??[];
        emit({state:after.state,name:job.name,id,role:route.role,root:route.root,bytes:after.bytes??undefined,total:after.sourceBytes??undefined,reason:after.reason??msg,actions});
        results.push({id,name:job.name,state:after.state,reason:after.reason??msg});
      }
      if(signal?.aborted||hooks?.shouldStop?.())break;
    }
  }
  return {results};
}
