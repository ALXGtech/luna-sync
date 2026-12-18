// Q04/C6. AI Cut 44e672b (MIT), ipcLunaMediaService.ts:467-481 waits for
// active downloads. Personal protects active runs and cancels scoped rows.
import {createHash} from 'node:crypto';
import {lstatSync,unlinkSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {destination,personalJobs} from './personal-destinations.mjs';
import {archivePin,directoryIdentity} from '../../luna-import/src/archive-identity.mts';
import {withArchiveWriter} from '../../luna-import/src/archive-writer.mts';
import {historyPath,openLibrary} from '../../luna-import/src/library.mts';
import {withCancellationPart} from '../../luna-import/src/partials.mts';
import {openQueue} from '../../luna-import/src/downloads-queue.mts';

const pendingCleanup=(state,reason,role)=>state==='Blocked'&&reason==='Cleanup pending'&&role==='archive';
const failedState=state=>state==='Blocked'||state==='Indeterminate';
export const cancelCandidate=job=>['Queued','Paused'].includes(job?.state)||failedState(job?.state)||(job?.state==='Transfer paused'&&job.role==='archive');
function hasStoredPartial(profile,root,name){
  try{
    const db=new DatabaseSync(historyPath(profile),{readOnly:true});
    try{
      db.exec('PRAGMA busy_timeout=5000');
      if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='partials'").get())return false;
      return !!db.prepare('SELECT 1 FROM partials WHERE target=?').get(join(root,name).toLowerCase());
    }finally{db.close()}
  }catch{return false}
}
const digest=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
const changed=()=>Error('Queue selection changed. Review again.');

export async function cancelSelection(base,ids,expected,restart=false){
  if(!Array.isArray(ids)||!ids.length||new Set(ids).size!==ids.length)throw Error('Invalid cancellation selection');
  if(restart&&ids.length!==1)throw changed();
  const catalog=new Map(personalJobs(base).map(row=>[row.id,row])),routes=new Map();
  const picks=ids.map(id=>{
    const row=catalog.get(id);if(!row)throw changed();
    if(!routes.has(row.root))routes.set(row.root,destination(base,row.root,row.role,{existingOnly:true}));
    const route=routes.get(row.root),local=typeof id==='number'?id:Number(id.split(':')[1]);
    if(route.displayId(local)!==id)throw changed();
    return {id,local,route};
  });
  const profiles=[...new Set(picks.map(p=>p.route.profile))].sort();
  let db,result;const schemas=new Map(),items=[],parked=[];
  async function locked(i){
    if(i<profiles.length)return withArchiveWriter(profiles[i],()=>locked(i+1));
    for(const route of routes.values()){
      const bound=destination(base,route.root,route.role,{existingOnly:true});
      if(bound.profile!==route.profile)throw changed();
    }
    for(const profile of profiles){
      const q=openQueue(profile,'update');if(!q)throw changed();
      const schema=db?`slot${schemas.size}`:'main';
      if(!db)db=q;else{q.close();db.prepare(`ATTACH DATABASE ? AS ${schema}`).run(join(profile,'downloads.sqlite'))}
      if(db.prepare(`PRAGMA ${schema}.journal_mode`).get().journal_mode!=='delete')throw Error('Unsupported queue journal');
      schemas.set(profile,schema);
    }
    db.exec('BEGIN IMMEDIATE');
    async function inspect(i){
      if(i===picks.length){
        const review={items,selection:digest(items),requiresConfirmation:!(items.length===1&&items[0].eligible&&items[0].bytes===0)};
        if(restart&&!items[0].eligible)throw changed();
        if(expected===undefined){result=review;return false}
        if(!isDeepStrictEqual(review,expected))throw changed();
        let count=0;
        for(const [k,item] of items.entries())if(item.eligible){
          const {local,route}=picks[k],schema=schemas.get(route.profile);
          const sql=item.state==='Transfer paused'||failedState(item.state)?`UPDATE ${schema}.runs SET status='Blocked',reason='Cleanup pending' WHERE id=?`:`DELETE FROM ${schema}.jobs WHERE id=?`;
          if(db.prepare(sql).run(local).changes!==1)throw changed();count++;
        }
        db.exec('COMMIT');result={changed:count,skipped:items.length-count};return true;
      }
      const {id,local,route}=picks[i],{profile,root,role}=route,schema=schemas.get(profile);
      const job=db.prepare(`SELECT * FROM ${schema}.jobs WHERE id=?`).get(local);
      if(!job||job.root!==root||job.role!==role)throw changed();
      const run=db.prepare(`SELECT 1 FROM ${schema}.sqlite_schema WHERE type='table' AND name='runs'`).get()&&db.prepare(`SELECT * FROM ${schema}.runs WHERE id=?`).get(local);
      const state=run?.status==='Claimed'&&run.checkpoint!=null?'Transfer paused':run?.status??job.state;
      const isPending=pendingCleanup(state,run?.reason,role);
      const isFailed=failedState(state)&&!isPending;
      let rootPin=null;try{rootPin=role==='archive'?archivePin(profile,root):directoryIdentity(root)}catch{rootPin=null}
      const owner=[directoryIdentity(profile),rootPin,job,run??null];
      const item={id,name:job.name,state,bytes:run?.checkpoint??run?.bytes??(run?null:0),eligible:rootPin!==null&&!run&&cancelCandidate(job),ownership:digest(owner)};
      items.push(item);
      if(restart&&(job.state!=='Queued'||job.intent!=='New'||state!=='Transfer paused'||!run.reason?.startsWith('Resume refused:')||role!=='archive'||run.workPart!=null||!job.cameraSerial||job.cameraOrigin!=='http://192.168.42.1'||!/-internal$/.test(job.media||'')||!(run.checkpoint>0)))throw changed();
      if(state!=='Transfer paused'&&!isPending&&!isFailed)return inspect(i+1);
      if(isFailed&&(role!=='archive'||run?.workPart!=null)){
        let workBytes=0,workPath=null;
        if(typeof run?.workPart==='string'&&run.workPart.endsWith('.part')&&rootPin!==null){
          const candidate=join(root,run.workPart);
          const st=lstatSync(candidate,{throwIfNoEntry:false});
          if(st&&st.isFile()&&!st.isSymbolicLink()){workBytes=st.size;workPath=candidate}
        }
        item.bytes=workBytes;
        item.ownership=digest([...owner,workPath??'none',workBytes]);
        item.eligible=true;parked.push({local,schema,token:run.token,workPath});
        return inspect(i+1);
      }
      if(role!=='archive'||run.workPart!=null)return inspect(i+1);
      if(rootPin===null){
        if(isFailed&&!hasStoredPartial(profile,root,job.name)){
          item.bytes=0;item.eligible=true;parked.push({local,schema,token:run.token});
          return inspect(i+1);
        }
        item.reason='Archive folder unavailable';return inspect(i+1);
      }
      if(!isFailed){
        const hasRuns=db.prepare(`SELECT 1 FROM ${schema}.sqlite_schema WHERE type='table' AND name='runs'`).get();
        const activeCount=hasRuns
          ?db.prepare(`SELECT count(*) AS n FROM ${schema}.jobs j LEFT JOIN ${schema}.runs r ON r.id=j.id WHERE j.role=? AND j.root=? AND j.targetKey=? AND COALESCE(r.status,j.state)<>'Verified'`).get(role,root,job.targetKey).n
          :db.prepare(`SELECT count(*) AS n FROM ${schema}.jobs WHERE role=? AND root=? AND targetKey=?`).get(role,root,job.targetKey).n;
        if(job.targetKey!==job.name.normalize('NFKC').toLowerCase()||activeCount!==1){
          item.reason='Ambiguous target reservation';return inspect(i+1);
        }
      }
      // Same handle and ownership checks as luna-import confirmTransfers. EOF
      // keeps the file. Never authorize based on the renderer's path or token.
      return withArchiveWriter(profile,async()=>{
        const lib=openLibrary(profile,role,root,true);let entered=false;
        try{
          await withCancellationPart(lib,{...job,checkpoint:run.checkpoint,cleanupPending:isPending,failedCancel:isFailed,allowCompletedFinal:!restart},async (bytes,partToken)=>{
            entered=true;
            if(!isFailed&&(isPending||!restart?bytes<run.checkpoint&&bytes!==0:bytes<run.checkpoint))throw changed();
            item.bytes=bytes;
            item.ownership=digest([...owner,partToken]);
            item.eligible=true;parked.push({local,schema,token:run.token});
            return inspect(i+1);
          });
          return expected!==undefined;
        }catch(error){if(entered)throw error;item.reason='Checkpoint ownership unavailable';return inspect(i+1)}
        finally{lib.close()}
      });
    }
    await inspect(0);
    if(expected!==undefined&&parked.length){
      for(const {workPath} of parked)if(workPath)try{unlinkSync(workPath)}catch{/* Already removed. */}
      db.exec('BEGIN IMMEDIATE');
      for(const {schema,local,token} of parked){
        if(db.prepare(`DELETE FROM ${schema}.runs WHERE id=? AND token=? AND status='Blocked' AND reason='Cleanup pending'`).run(local,token).changes!==1)throw changed();
        if(!restart)db.prepare(`DELETE FROM ${schema}.jobs WHERE id=?`).run(local);
      }
      db.exec('COMMIT');
    }
    return result;
  }
  try{return await locked(0)}finally{db?.close()}
}
