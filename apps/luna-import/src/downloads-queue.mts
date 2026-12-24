import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {hostname} from 'node:os';
import {lstatSync} from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import {join} from 'node:path';
import {checkedDir,openLibrary} from './library.mts';
import {directory} from './source.mts';
import {acquireArchiveLock} from './archive-lock.mts';
import {archivePin} from './archive-identity.mts';
import {checkWriterTarget,withArchiveWriter} from './archive-writer.mts';
import {inspectNew,type InspectNewOptions} from './inspect-new.mts';
import {eligible} from './index.mts';
import {verifyLocalClaim} from './downloads-reconcile.mts';
import {verificationRetry} from './verification-retry.mts';

const schema=`CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  role TEXT NOT NULL CHECK(role IN ('archive','work')), root TEXT COLLATE NOCASE NOT NULL,
  name TEXT NOT NULL, targetKey TEXT NOT NULL, media TEXT NOT NULL,
  source TEXT NOT NULL, version TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('Queued','Paused')),
  intent TEXT NOT NULL DEFAULT 'New' CHECK(intent IN ('New','Restore')), priorBytes INTEGER,
  generation INTEGER NOT NULL DEFAULT 0,
  cameraOrigin TEXT, cameraSerial TEXT, sourceBytes INTEGER, priorSha256 TEXT,
  saveLrv INTEGER NOT NULL DEFAULT 0 CHECK(saveLrv IN (0,1)), localAddress TEXT,
  UNIQUE(role,root,media,source,version,generation), UNIQUE(role,root,targetKey,generation)
) STRICT`;
const key=(name:string)=>name.normalize('NFKC').toLowerCase();
// Synchronous queue transactions only. Workers retain their outer lease across I/O.
function queueMutation<A extends unknown[],R>(run:(profile:string,...args:A)=>R){
  return (profile:string,...args:A):R=>{
    const release=acquireArchiveLock(profile,'mutation');
    try{return run(profile,...args)}finally{release()}
  };
}
export function openQueue(profile:string,mode:'read'|'update'|'create'){
  const path=join(checkedDir(profile),'downloads.sqlite');
  for(const suffix of ['','-journal','-wal','-shm']){
    const st=lstatSync(path+suffix,{throwIfNoEntry:false});
    if(st&&(!st.isFile()||st.nlink!==1))throw Error('Unsafe queue file');
  }
  if(mode!=='create'&&!lstatSync(path,{throwIfNoEntry:false}))return null;
  const db=new DatabaseSync(path,{readOnly:mode==='read'});
  try{db.exec('PRAGMA busy_timeout=5000');return db}catch(e){db.close();throw e}
}
const open=openQueue;
export function listJobs(profile:string){
  const db=open(profile,'read');if(!db)return [];
  try{
    db.exec('BEGIN');
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='runs'").get())return db.prepare('SELECT * FROM jobs ORDER BY id').all();
    const paused=db.prepare('PRAGMA table_info(runs)').all().some(c=>c.name==='checkpoint');
    return db.prepare(`SELECT j.*, ${paused?"CASE WHEN r.status='Claimed' AND r.checkpoint IS NOT NULL THEN 'Transfer paused' ELSE r.status END AS status,r.checkpoint,CASE WHEN r.checkpoint IS NOT NULL THEN r.token END AS resumeToken":"r.status"},r.bytes,r.sha256,r.reason FROM jobs j LEFT JOIN runs r ON r.id=j.id ORDER BY j.id`).all()
      .map(({status,...j})=>({...j,state:status??j.state}));
  }finally{db.close()}
}
// Side table preserves existing reservations and AUTOINCREMENT history. Triggers also
// fence pause/cancel from a client still using the original two-state schema.
const runSchema=`CREATE TABLE IF NOT EXISTS runs(id INTEGER PRIMARY KEY,token TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('Claimed','Blocked','Indeterminate','Verified')),reason TEXT,bytes INTEGER,sha256 TEXT) STRICT;
  CREATE TRIGGER IF NOT EXISTS fence_update BEFORE UPDATE ON jobs WHEN EXISTS(SELECT 1 FROM runs WHERE id=OLD.id)
    BEGIN SELECT RAISE(ABORT,'Job fenced'); END;
  CREATE TRIGGER IF NOT EXISTS fence_delete BEFORE DELETE ON jobs WHEN EXISTS(SELECT 1 FROM runs WHERE id=OLD.id)
    BEGIN SELECT RAISE(ABORT,'Job fenced'); END;`;
export const claimNext=queueMutation(function(profile:string,camera?:{origin:string,archive:string,role?:'archive'|'work',name?:string,jobId?:number,retryIdentityTimeout?:boolean,retryVerification?:boolean,resume?:{id:number,token:string}}){
  const db=open(profile,'update');if(!db)return null;
  try{
    db.exec('BEGIN IMMEDIATE');db.exec(runSchema);
    if(!db.prepare('PRAGMA table_info(runs)').all().some(c=>c.name==='ownerPid'))db.exec('ALTER TABLE runs ADD COLUMN ownerPid INTEGER; ALTER TABLE runs ADD COLUMN ownerHost TEXT');
    if(!db.prepare('PRAGMA table_info(runs)').all().some(c=>c.name==='checkpoint'))db.exec('ALTER TABLE runs ADD COLUMN checkpoint INTEGER');
    if(!db.prepare('PRAGMA table_info(runs)').all().some(c=>c.name==='workPart'))db.exec('ALTER TABLE runs ADD COLUMN workPart TEXT');
    if(camera?.retryVerification){
      const job=db.prepare(`SELECT j.*,r.status,r.reason FROM jobs j JOIN runs r USING(id) WHERE j.id=? AND j.name=? AND j.root=? AND j.role=? AND j.cameraOrigin=? AND j.state='Queued'
        AND r.bytes IS NULL AND r.sha256 IS NULL AND r.workPart IS NULL AND r.checkpoint IS NULL`).get(camera.jobId??null,camera.name??null,camera.archive,camera.role??'archive',camera.origin);
      if(!job||camera.resume||camera.retryIdentityTimeout||!verificationRetry({...job,state:job.status}))throw Error('Job no longer eligible for verification retry');
      const token=randomUUID();db.prepare("UPDATE runs SET status='Claimed',token=?,ownerPid=?,ownerHost=? WHERE id=?").run(token,process.pid,hostname(),job.id);
      db.exec('COMMIT');return {job,token};
    }
    if(camera?.resume){
      const {id,token:old}=camera.resume;
      const job=db.prepare(`SELECT j.*,r.checkpoint,r.workPart FROM jobs j JOIN runs r USING(id) WHERE j.id=? AND j.intent='New' AND j.cameraOrigin=? AND j.root=? AND j.role=? AND r.status='Claimed' AND r.token=? AND r.checkpoint IS NOT NULL`).get(id,camera.origin,camera.archive,camera.role??'archive',old);
      if(!job)throw Error('Stale transfer checkpoint claim');
      const token=randomUUID();db.prepare('UPDATE runs SET checkpoint=NULL,token=?,ownerPid=?,ownerHost=? WHERE id=?').run(token,process.pid,hostname(),id);
      db.exec('COMMIT');return {job,token};
    }
    if(camera?.retryIdentityTimeout===true){
      // Explicit Save already re-reserved this pin. Rotate the lease in place;
      // never expose a formerly fenced row to the ordinary queue consumer.
      const job=db.prepare(`SELECT j.* FROM jobs j JOIN runs r USING(id) WHERE j.id=? AND j.name=? AND j.role=? AND j.root=? AND j.cameraOrigin=?
        AND j.cameraSerial IS NOT NULL AND j.intent='New' AND j.state='Queued' AND r.status='Blocked' AND r.reason IN ('Camera did not respond','Camera identity unconfirmed')
        AND r.bytes IS NULL AND r.sha256 IS NULL AND r.checkpoint IS NULL AND r.workPart IS NULL`).get(camera.jobId??null,camera.name??null,camera.role??'archive',camera.archive,camera.origin);
      if(!job)throw Error('Job no longer eligible for retry');
      const token=randomUUID();db.prepare("UPDATE runs SET status='Claimed',reason=NULL,token=?,ownerPid=?,ownerHost=? WHERE id=?").run(token,process.pid,hostname(),job.id);
      db.exec('COMMIT');return {job,token};
    }
    const modern=db.prepare('PRAGMA table_info(jobs)').all().some(c=>c.name==='cameraOrigin');
    const filter=camera?(modern?'cameraOrigin=? AND root=?':'0'):(modern?'cameraOrigin IS NULL':'1');
    const job=db.prepare(`SELECT * FROM jobs WHERE ${filter} AND role=? AND (? IS NULL OR name=?) AND (? IS NULL OR id=?) AND state='Queued' AND id NOT IN (SELECT id FROM runs) ORDER BY id LIMIT 1`).get(...(camera&&modern?[camera.origin,camera.archive]:[]),camera?.role??'archive',camera?.name??null,camera?.name??null,camera?.jobId??null,camera?.jobId??null);
    const token=randomUUID();
    if(job)db.prepare("INSERT INTO runs(id,token,status,ownerPid,ownerHost) VALUES(?,?,'Claimed',?,?)").run(job.id,token,process.pid,hostname());
    db.exec('COMMIT');return job?{job,token}:null;
  }finally{db.close()}
});
export async function reconcileJob(profile:string,id:number){
  return withArchiveWriter(profile,()=>reconcileClaim(profile,id));
}
async function reconcileClaim(profile:string,id:number){
  if(!Number.isSafeInteger(id)||id<=0)throw Error('Invalid job id');
  const db=open(profile,'update');if(!db)throw Error('Queue unavailable');
  try{
    db.exec('BEGIN IMMEDIATE');
    const job=db.prepare('SELECT j.*,r.* FROM jobs j JOIN runs r USING(id) WHERE j.id=?').get(id);
    if(!job||job.status!=='Claimed'||job.state!=='Queued')throw Error('Expected a Claimed job');
    if(job.intent==='Restore')throw Error('Restore claim requires proof of new publication');
    if(job.cameraOrigin)throw Error('Camera claim requires independent publication evidence');
    if(job.ownerHost!==hostname()||typeof job.ownerPid!=='number'||!Number.isSafeInteger(job.ownerPid)||job.ownerPid<=0)throw Error('Unknown claim owner');
    let absent=false;
    try{process.kill(job.ownerPid,0)}catch(e){absent=(e as NodeJS.ErrnoException).code==='ESRCH'}
    if(!absent)throw Error('Claim owner active or unknown');
    checkWriterTarget(profile,String(job.root));
    return await verifyLocalClaim(profile,job,(bytes,sha256)=>{
      checkWriterTarget(profile,String(job.root));
      if(db.prepare("UPDATE runs SET status='Verified',bytes=?,sha256=?,reason='Reconciled locally' WHERE id=? AND token=? AND status='Claimed'")
        .run(bytes,sha256,id,job.token).changes!==1)throw Error('Claim lost');
      db.exec('COMMIT');return {id,state:'Verified',bytes,sha256};
    });
  }finally{db.close()}
}
export const parkTransfer=queueMutation(function(profile:string,id:number,token:string,offset:number,workPart?:string,reason?:string){
  const db=open(profile,'update');if(!db)throw Error('Queue unavailable');
  try{if(!db.prepare("UPDATE runs SET checkpoint=?,workPart=?,reason=?,token=?,ownerPid=NULL,ownerHost=NULL WHERE id=? AND token=? AND status='Claimed' AND checkpoint IS NULL").run(offset,workPart??null,reason??null,randomUUID(),id,token).changes)throw Error('Claim lost')}
  finally{db.close()}
});
export const pauseRestore=queueMutation(function(profile:string,id:number,token:string){
  const db=open(profile,'update');if(!db)throw Error('Queue unavailable');
  try{
    db.exec('BEGIN IMMEDIATE');
    if(db.prepare("DELETE FROM runs WHERE id=? AND token=? AND status='Claimed' AND checkpoint IS NULL").run(id,token).changes!==1)throw Error('Claim lost');
    if(db.prepare("UPDATE jobs SET state='Paused' WHERE id=? AND intent='Restore'").run(id).changes!==1)throw Error('Restore job unavailable');
    db.exec('COMMIT');
  }catch(e){try{db.exec('ROLLBACK')}catch{};throw e}finally{db.close()}
});
export const finishRun=queueMutation(function(profile:string,id:number,token:string,result:{status:'Verified',bytes:number,sha256:string}|{status:'Blocked'|'Indeterminate',reason:string}){
  const db=open(profile,'update');if(!db)throw Error('Queue unavailable');
  try{
    const ok=result.status==='Verified';
    if(!db.prepare(`UPDATE runs SET status=?,bytes=?,sha256=?,reason=? WHERE id=? AND token=? AND status='Claimed'`)
      .run(result.status,ok?result.bytes:null,ok?result.sha256:null,ok?null:result.reason,id,token).changes)throw Error('Claim lost');
  }finally{db.close()}
});
type Request={archive:string,media:string,catalog:unknown,selected?:{name:string,version:string}[]};
async function scan(profile:string,r:Request,options?:InspectNewOptions){
  const s=await inspectNew(r.catalog,r.media,profile,r.archive,false,options);
  if(!('root' in s)||!s.root)throw Error(s.state);
  return s;
}
export async function inspectQueue(profile:string,r:Request,options?:InspectNewOptions){
  const s=await scan(profile,r,options);
  const jobs=new Map(listJobs(profile).filter(j=>j.state!=='Verified'&&String(j.root).toLowerCase()===s.root.toLowerCase()).map(j=>[j.targetKey,j]));
  const rows=s.rows.map(row=>{
    const job=jobs.get(key(row.name));
    if(!job)return row;
    const queueState=job.media===r.media&&job.source===row.source?(job.state==='Queued'?'Already queued':job.state):'Target reserved';
    return {...row,queueState,jobId:job.id};
  });
  const available=(name:string)=>!jobs.has(key(name));
  return {...s,rows,inspectNew:s.inspectNew.filter(available),restoreCandidates:s.restoreCandidates.filter(available)};
}
function upgradeJobs(db:DatabaseSync){
  db.exec(schema);
  if(String(db.prepare("SELECT sql FROM sqlite_schema WHERE name='jobs'").get()?.sql).includes("'work'")){
    if(!db.prepare('PRAGMA table_info(jobs)').all().some(c=>c.name==='cameraSerial'))db.exec('ALTER TABLE jobs ADD COLUMN cameraSerial TEXT');
    return;
  }
  const seq=db.prepare("SELECT seq FROM sqlite_sequence WHERE name='jobs'").get()?.seq??0;
  db.exec('ALTER TABLE jobs RENAME TO old_jobs');db.exec(schema);
  const columns=db.prepare('PRAGMA table_info(old_jobs)').all().map(c=>'"'+String(c.name).replaceAll('"','""')+'"').join(',');
  db.exec(`INSERT INTO jobs(${columns}) SELECT ${columns} FROM old_jobs; DROP TABLE old_jobs`);
  db.prepare("UPDATE sqlite_sequence SET seq=max(seq,?) WHERE name='jobs'").run(seq);
}
// Legacy profiles can reserve at their existing binding without being enrolled.
// Once enrollment has started, a missing or mismatched marker must fail closed.
type CameraPin={origin:string,sizes:Map<string,number>,saveLrv?:boolean,localAddress?:string,serial?:string|null};
export async function enqueue(profile:string,r:Request,intent:'New'|'Restore'='New',camera?:CameraPin){
  const release=acquireArchiveLock(profile,'mutation');
  try{return await reserve(profile,r,intent,camera)}finally{release()}
}
async function reserve(profile:string,r:Request,intent:'New'|'Restore',camera?:CameraPin){
  if(!camera&&/-internal$/.test(r.media))throw Error('Use explicit camera enqueue');
  const pin=archivePin(profile,r.archive);
  if(!Array.isArray(r.selected)||!r.selected.length)throw Error('Explicit selection required');
  const s=await scan(profile,r,{focusNames:new Set(r.selected.map(p=>p?.name).filter((n):n is string=>typeof n==='string'))});
  const picks=r.selected.map(p=>{
    if(!camera&&(!p||!eligible(p.name)))throw Error('Ineligible fixture selection');
    const row=s.rows.find(row=>row.name===p?.name&&row.state===(intent==='New'?'New':'Previously removed'));
    if(!row||typeof p.version!=='string'||!p.version.trim()||p.version.includes('\0'))throw Error('Ineligible selection or missing version');
    if(intent==='Restore'&&(!row.receipt||row.receipt.bytes<=0||(camera?row.receipt.bytes!==camera.sizes.get(p.name):row.receipt.sha256!==p.version)))throw Error('Stale restore receipt');
    return {...row,version:p.version};
  });
  if(r.media.includes('\0'))throw Error('Invalid media');
  const db=open(profile,'create')!;
  try{
    db.exec('BEGIN IMMEDIATE');upgradeJobs(db);db.exec(runSchema);
    const latest=db.prepare(`SELECT j.*,r.status FROM jobs j LEFT JOIN runs r USING(id)
      WHERE role='archive' AND root=? AND targetKey=? ORDER BY generation DESC LIMIT 1`);
    const add=db.prepare(`INSERT INTO jobs(role,root,name,targetKey,media,source,version,state,intent,priorBytes,generation,cameraOrigin,sourceBytes,priorSha256,saveLrv,localAddress,cameraSerial)
      VALUES('archive',?,?,?,?,?,?,'Queued',?,?,?,?,?,?,?,?,?)`);
    let created=0;
    for(const p of picks){
      const prev=latest.get(s.root,key(p.name));
      if(prev){
        if(prev.media!==r.media||prev.source!==p.source||prev.cameraOrigin!==(camera?.origin??null)||prev.cameraSerial!==(camera?.serial??null))throw Error('Target reserved');
        if(!(camera&&intent==='Restore'&&prev.status==='Verified')&&(prev.version!==p.version||prev.sourceBytes!==(camera?.sizes.get(p.name)??null)))throw Error('Target reserved');
        if(intent==='New'&&prev.intent===intent)continue;
        if(intent!=='Restore'||prev.status!=='Verified')throw Error('Target reserved');
      }
      created+=Number(add.run(s.root,p.name,key(p.name),r.media,p.source,p.version,intent,p.receipt?.bytes??null,prev?Number(prev.generation)+1:0,camera?.origin??null,camera?.sizes.get(p.name)??null,p.receipt?.sha256??null,camera?.saveLrv===true?1:0,camera?.localAddress??null,camera?.serial??null).changes);
    }
    if(archivePin(profile,s.root)!==pin)throw Error('Archive binding changed');
    db.exec('COMMIT');return {created};
  }finally{db.close()} // Closing rolls back any uncommitted batch.
}
export async function reserveWork(profile:string,root:string,origin:string,media:string,picks:{name:string,size:number|null,version:string}[],localAddress?:string,serial:string|null=null){
  const release=acquireArchiveLock(profile,'mutation');
  try{
    const lib=openLibrary(profile,'work',root,true);
    try{
      for(const {name} of picks){const state=await lib.inspect(media,name);if(state!=='new')throw Error(state)}
      const db=open(profile,'create')!;
      try{
        db.exec('BEGIN IMMEDIATE');upgradeJobs(db);db.exec(runSchema);
        const lookup=db.prepare("SELECT * FROM jobs WHERE role='work' AND root=? AND targetKey=?");
        const insert=db.prepare("INSERT INTO jobs(role,root,name,targetKey,media,source,version,state,cameraOrigin,sourceBytes,localAddress,cameraSerial) VALUES('work',?,?,?,?,?,?,'Queued',?,?,?,?)");
        let created=0;
        for(const {name,size,version} of picks){
          const prev=lookup.get(lib.root,key(name));
          if(prev){if(prev.media!==media||prev.source!==directory+name||prev.cameraOrigin!==origin||prev.cameraSerial!==serial||prev.sourceBytes!==size||prev.version!==version)throw Error('Target reserved');continue}
          insert.run(lib.root,name,key(name),media,directory+name,version,origin,size,localAddress??null,serial);created++;
        }
        db.exec('COMMIT');return {created};
      }finally{db.close()}
    }finally{lib.close()}
  }finally{release()}
}
export const changeJobs=queueMutation(function(profile:string,{action,ids}:{action:'pause'|'resume',ids:number[]}){
  if(action!=='pause'&&action!=='resume')throw Error('Invalid bulk action');
  if(!Array.isArray(ids)||!ids.length||ids.some(id=>!Number.isSafeInteger(id)||id<=0)||new Set(ids).size!==ids.length)throw Error('Expected distinct positive job ids');
  const db=open(profile,'update');if(!db)throw Error('Queue empty');
  try{
    db.exec('BEGIN IMMEDIATE');
    const update=db.prepare('UPDATE jobs SET state=? WHERE id=? AND state=?'); // runs fence rejects claimed/finished jobs
    const pause=action==='pause';
    for(const id of ids)if(update.run(pause?'Paused':'Queued',id,pause?'Queued':'Paused').changes!==1)throw Error(`Job #${id} no longer eligible; no jobs changed.`);
    db.exec('COMMIT');return {changed:ids.length};
  }finally{db.close()} // Rolls back the entire request on a stale or fenced row.
});
// Unclaimed reservations have no owned staging data. Never infer ownership from a filename.
export const confirmCancellation=queueMutation(function(profile:string,{action,jobs}:{action:'cancel'|'keep',jobs:{id:number,state:string}[]}){
  if(action!=='cancel'&&action!=='keep')throw Error('Invalid confirmation');
  if(!Array.isArray(jobs)||!jobs.length||jobs.some(j=>!Number.isSafeInteger(j?.id)||j.id<=0||!['Queued','Paused'].includes(j.state))||new Set(jobs.map(j=>j.id)).size!==jobs.length)throw Error('Invalid cancellation snapshot');
  const db=open(profile,'update');if(!db)return {stale:true};
  try{
    db.exec('BEGIN IMMEDIATE');
    const hasRuns=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='runs'").get();
    const state=db.prepare('SELECT state FROM jobs WHERE id=?'+(hasRuns?' AND id NOT IN (SELECT id FROM runs)':''));
    if(jobs.some(j=>state.get(j.id)?.state!==j.state))return {stale:true};
    const apply=db.prepare(action==='keep'?"UPDATE jobs SET state='Paused' WHERE id=?":"DELETE FROM jobs WHERE id=?");
    for(const j of jobs)if(action==='cancel'||j.state==='Queued')apply.run(j.id);
    db.exec('COMMIT');return {stale:false,count:jobs.length};
  }finally{db.close()}
});
export const changeJob=queueMutation(function(profile:string,action:'pause'|'resume'|'cancel',id:number){
  if(!Number.isSafeInteger(id)||id<=0)throw Error('Invalid job id');
  const db=open(profile,'update');if(!db)throw Error('Queue empty');
  try{
    const sql={pause:"UPDATE jobs SET state='Paused' WHERE id=? AND state='Queued'",
      resume:"UPDATE jobs SET state='Queued' WHERE id=? AND state='Paused'",
      cancel:"DELETE FROM jobs WHERE id=? AND state IN ('Queued','Paused')"};
    if(!db.prepare(sql[action]).run(id).changes)throw Error('Unknown job or invalid transition');
     return {id,action};
   }finally{db.close()}
});
function defaultPidAlive(pid:number):boolean{
  if(!Number.isInteger(pid)||pid<=0)return false;
  try{process.kill(pid,0);return true}catch(err){return (err as NodeJS.ErrnoException).code==='EPERM'}
}
async function dirTreeBytes(dir:string):Promise<number>{
  let total=0,entries;
  try{entries=await fsPromises.readdir(dir,{withFileTypes:true})}catch{return 0}
  for(const entry of entries){
    if(entry.isSymbolicLink())continue;
    const full=join(dir,entry.name);
    if(entry.isDirectory())total+=await dirTreeBytes(full);
    else if(entry.isFile()){try{total+=(await fsPromises.lstat(full)).size}catch{/* ignore */}}
  }
  return total;
}
function slotHasLiveRestore(slotDir:string,isPidAlive:(pid:number)=>boolean):boolean{
  const dbPath=join(slotDir,'downloads.sqlite');
  if(!lstatSync(dbPath,{throwIfNoEntry:false}))return false;
  let db:DatabaseSync|undefined;
  try{
    db=new DatabaseSync(dbPath,{readOnly:true});
    db.exec('PRAGMA busy_timeout=2000');
    const hasRuns=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='runs'").get();
    if(!hasRuns)return false;
    const cols=db.prepare('PRAGMA table_info(runs)').all() as Array<{name?:string}>;
    const hasOwnerPid=cols.some(c=>c.name==='ownerPid');
    const sql=hasOwnerPid
      ?"SELECT r.ownerPid,r.ownerHost FROM runs r JOIN jobs j USING(id) WHERE j.intent='Restore' AND r.status='Claimed'"
      :"SELECT 1 AS live FROM runs r JOIN jobs j USING(id) WHERE j.intent='Restore' AND r.status='Claimed'";
    const rows=db.prepare(sql).all() as Array<{ownerPid?:number|null,ownerHost?:string|null,live?:number}>;
    const host=hostname();
    for(const row of rows){
      if(!hasOwnerPid)return true;
      if(row.ownerHost&&row.ownerHost!==host)return true;
      if(!Number.isInteger(row.ownerPid)||isPidAlive(row.ownerPid as number))return true;
    }
    return false;
  }catch{return true}
  finally{try{db?.close()}catch{/* ignore */}}
}
export async function cleanupOrphanRestores(
  profileDir:string,
  options:{isPidAlive?:(pid:number)=>boolean}={},
):Promise<{removedDirs:number,reclaimedBytes:number,skippedSlots:number}>{
  const isPidAlive=options.isPidAlive??defaultPidAlive;
  const destinationsDir=join(profileDir,'destinations');
  let slots;
  try{slots=await fsPromises.readdir(destinationsDir,{withFileTypes:true})}
  catch{return {removedDirs:0,reclaimedBytes:0,skippedSlots:0}}
  let removedDirs=0,reclaimedBytes=0,skippedSlots=0;
  for(const slot of slots){
    if(!slot.isDirectory()||slot.isSymbolicLink())continue;
    const slotDir=join(destinationsDir,slot.name);
    if(slotHasLiveRestore(slotDir,isPidAlive)){skippedSlots+=1;continue}
    let children;
    try{children=await fsPromises.readdir(slotDir,{withFileTypes:true})}catch{continue}
    for(const child of children){
      if(!/^restore-[A-Za-z0-9_-]+$/.test(child.name))continue;
      const candidate=join(slotDir,child.name);
      try{
        const st=await fsPromises.lstat(candidate);
        if(!st.isDirectory()||st.isSymbolicLink())continue;
        const bytes=await dirTreeBytes(candidate);
        await fsPromises.rm(candidate,{recursive:true,force:true});
        removedDirs+=1;reclaimedBytes+=bytes;
      }catch{/* ignore busy/inaccessible dir */}
    }
  }
  return {removedDirs,reclaimedBytes,skippedSlots};
}
