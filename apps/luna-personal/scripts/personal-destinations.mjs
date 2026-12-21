import {lstatSync,mkdirSync,readdirSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {checkedDir,disjoint,historyPath,openLibrary} from '../../luna-import/src/library.mts';
import {acquireArchiveLock} from '../../luna-import/src/archive-lock.mts';
import {listJobs,openQueue} from '../../luna-import/src/downloads-queue.mts';
import {directoryIdentity,enrollPinnedArchive,marker as archiveMarker} from '../../luna-import/src/archive-identity.mts';
import {review as reviewRelocation,verifyMovedDirectory} from '../../luna-import/src/relocation.mts';
import {checkOfflineDatabase} from '../../luna-import/src/inspect-new.mts';

const stat=p=>lstatSync(p,{throwIfNoEntry:false});
function local(p){
  if(typeof p!=='string'||!(/^[a-z]:[\\/]/i.test(p))||p.slice(2).includes(':')||p.split(/[\\/]/).includes('..'))throw Error('Invalid local directory');
  return resolve(p);
}
function checkDestinationDir(requested){
  const target=local(requested);
  try{return checkedDir(target)}
  catch(e){
    if(e?.code==='ENOENT')throw Error(`Destination folder is unavailable (does not exist): ${target}`);
    if(e?.message==='unknown')throw Error(`Destination folder path uses an unsupported symlink or junction: ${target}`);
    throw e;
  }
}
function checkProfileDir(base){
  try{return checkedDir(base)}
  catch(e){
    if(e?.code==='ENOENT')throw Error('Sync profile folder is missing');
    if(e?.message==='unknown')throw Error(`App folder path uses an unsupported symlink or junction: ${base}`);
    throw e;
  }
}
export {checkDestinationDir};
function ensureDir(p){
  if(!stat(p)){
    if(dirname(p)===p)throw Error('Profile drive unavailable');
    ensureDir(dirname(p));mkdirSync(p,{recursive:true});
  }
  return checkProfileDir(p);
}
function bindings(profile){
  const file=historyPath(profile);
  if(!stat(file))return {rows:[],aliases:[]};
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    db.exec('PRAGMA busy_timeout=5000');
    db.prepare('SELECT role,media,source,name,bytes,sha256 FROM receipts LIMIT 0').all();
    const rows=db.prepare('SELECT role,path FROM roots').all();
    const hasAliases=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='root_aliases'").get();
    const aliases=hasAliases?db.prepare('SELECT role,old_path AS path FROM root_aliases').all():[];
    return {rows,aliases};
  }finally{db.close()}
}
function catalog(base,create=false){
  const path=join(base,'destinations.sqlite');
  for(const suffix of ['','-journal','-wal','-shm']){
    const s=stat(path+suffix);
    if(s&&(!s.isFile()||s.nlink!==1||s.isSymbolicLink()))throw Error('Unsafe destination catalog');
  }
  if(!create&&!stat(path))return null;
  const db=new DatabaseSync(path,{readOnly:!create});
  try{db.exec('PRAGMA busy_timeout=5000');return db}catch(e){db.close();throw e}
}
// The slot is permanent, independent of enumeration order and local job numbers.
function histories(base,offline=false){
  function check(path){if(offline&&stat(path))checkOfflineDatabase(path)}
  const parent=join(base,'destinations');
  const slots=stat(parent)?readdirSync(checkedDir(parent)).sort():[];
  check(join(base,'destinations.sqlite'));
  const db=catalog(base);
  let records;
  try{records=db?db.prepare('SELECT id,path,role,physical FROM destinations ORDER BY id').all():[]}finally{db?.close()}
  if(records.length!==slots.length||records.some(r=>!slots.includes(String(r.id))))throw Error('Missing destination history');
  const roots=[];
  return ['',...slots].map(slot=>{
    if(slot&&(!/^[1-9]\d*$/.test(slot)||!Number.isSafeInteger(Number(slot)+1)))throw Error('Invalid destination history');
    const profile=slot?checkedDir(join(parent,slot)):base;
    check(historyPath(profile));check(join(profile,'downloads.sqlite'));
    const {rows,aliases}=bindings(profile);
    const record=slot&&records.find(r=>String(r.id)===slot);
    if(slot&&(rows.length!==1||rows[0].path!==record.path||rows[0].role!==record.role))throw Error('Incomplete destination history');
    for(const {role,path} of rows){
      if(!['archive','work'].includes(role)||local(path)!==path)throw Error('Invalid destination binding');
      disjoint(base,path);
      for(const other of roots)disjoint(other,path);
      roots.push(path);
    }
    const jobs=listJobs(profile);
    const knownJobRoot=j=>rows.some(r=>r.role===j.role&&r.path.toLowerCase()===j.root.toLowerCase())||
      ((j.status??j.state)==='Verified'&&aliases.some(a=>a.role===j.role&&a.path.toLowerCase()===j.root.toLowerCase()));
    if(jobs.some(j=>!knownJobRoot(j)))throw Error('Unbound job history');
    return {slot,record,profile,rows,aliases,jobs,displayId:id=>slot?`${slot}:${id}`:id};
  });
}

export function archiveRoots(base){
  base=local(base);
  return stat(base)?histories(checkedDir(base),true).flatMap(h=>h.rows.filter(r=>r.role==='archive').map(r=>r.path)):[];
}
function clearedIds(profile){
  const db=openQueue(profile,'read');if(!db)return new Set();
  try{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='cleared_runs'").get())return new Set();
    return new Set(db.prepare('SELECT id FROM cleared_runs').all().map(r=>Number(r.id)));
  }finally{db.close()}
}

export function personalJobs(base){
  base=local(base);
  if(!stat(base)){return []}
  return histories(checkedDir(base)).flatMap(({profile,rows,jobs,displayId})=>{
    const hidden=clearedIds(profile);
    return jobs.filter(j=>!((j.status??j.state)==='Verified'&&hidden.has(Number(j.id)))).map(j=>{
      const state=j.status??j.state;
      const activeRoot=rows.find(r=>r.role===j.role)?.path??j.root;
      const candidatePath=activeRoot&&j.name?join(activeRoot,j.name):null;
      const st=candidatePath?stat(candidatePath):null;
      const filePresent=Boolean(st&&st.isFile()&&!st.isSymbolicLink());
      return {
        id:displayId(j.id),name:j.name,role:j.role,root:activeRoot,state,
        bytes:j.bytes,total:j.sourceBytes,reason:j.reason,sha256:j.sha256,
        filePresent,localPath:filePresent?candidatePath:null,
      };
    });
  });
}

export function clearFinishedJobs(base){
  base=local(base);
  if(!stat(base))return {cleared:0};
  let cleared=0;
  for(const {profile,jobs} of histories(checkedDir(base))){
    const finished=jobs.filter(j=>(j.status??j.state)==='Verified').map(j=>Number(j.id));
    if(!finished.length)continue;
    const release=acquireArchiveLock(profile,'mutation');
    try{
      const db=openQueue(profile,'update');if(!db)continue;
      try{
        db.exec('BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS cleared_runs(id INTEGER PRIMARY KEY) STRICT');
        const ins=db.prepare('INSERT OR IGNORE INTO cleared_runs(id) VALUES(?)');
        for(const id of finished)cleared+=ins.run(id).changes;
        db.exec('COMMIT');
      }finally{db.close()}
    }finally{release()}
  }
  return {cleared};
}

export function cameraReviewJobs(base){
  base=local(base);
  return stat(base)?histories(checkedDir(base),true).flatMap(({jobs,displayId})=>jobs.map(j=>({...j,id:displayId(j.id)}))):[];
}

export function destination(base,requested,role='archive',{existingOnly=false,allowUnbound=false}={}){
  if(!['archive','work'].includes(role))throw Error('Invalid destination role');
  base=local(base);
  const root=checkDestinationDir(requested);
  disjoint(base,root);
  if(existingOnly&&allowUnbound&&!stat(base))return null;
  base=existingOnly?checkProfileDir(base):ensureDir(base);
  const all=histories(base,existingOnly);
  for(const history of all)for(const row of history.rows){
    if(row.path.toLowerCase()===root.toLowerCase()){
      if(history.record&&history.record.physical!==directoryIdentity(root))throw Error('Destination folder was replaced');
      if(existingOnly&&row.role!==role)throw Error('Destination role mismatch');
      if(!existingOnly)openLibrary(history.profile,row.role,root,true).close();
      return {profile:history.profile,role:row.role,root,displayId:history.displayId};
    }
    disjoint(row.path,root);
  }
  if(existingOnly){if(allowUnbound)return null;throw Error('Missing destination history')}
  const parent=ensureDir(join(base,'destinations'));
  const slot=String(Math.max(...all.map(h=>Number(h.slot)))+1);
  const profile=join(parent,slot);
  const physical=directoryIdentity(root);
  const db=catalog(base,true);
  try{
    db.exec('BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS destinations(id INTEGER PRIMARY KEY,path TEXT COLLATE NOCASE UNIQUE NOT NULL,role TEXT NOT NULL,physical TEXT NOT NULL) STRICT');
    db.prepare('INSERT INTO destinations VALUES(?,?,?,?)').run(Number(slot),root,role,physical);
    mkdirSync(profile); // Exclusive: competing creators cannot replace a binding.
    openLibrary(profile,role,root).close();
    db.exec('COMMIT');
  }finally{db.close()}
  return {profile,role,root,displayId:id=>`${slot}:${id}`};
}

export function ensureArchiveEnrolled(profile,root){
  const checked=checkedDir(local(root));
  if(stat(join(checked,archiveMarker)))return;
  enrollPinnedArchive(profile,checked,directoryIdentity(checked));
}

function findBoundArchive(base,currentRoot){
  base=local(base);
  const target=local(currentRoot);
  if(!stat(base))throw Error('Missing destination history');
  const checkedBase=checkedDir(base);
  const all=histories(checkedBase,true);
  const match=all.find(h=>h.rows.some(r=>r.role==='archive'&&r.path.toLowerCase()===target.toLowerCase()));
  if(!match)throw Error('Missing destination history');
  return {base:checkedBase,all,match};
}

function validateRelocationCandidate(base,all,match,candidateRoot){
  const candidate=checkedDir(local(candidateRoot));
  disjoint(base,candidate);
  for(const h of all){
    if(h===match)continue;
    for(const row of h.rows)disjoint(row.path,candidate);
  }
  return candidate;
}

export async function locateArchiveReview(base,currentRoot,candidateRoot,signal){
  const {base:checkedBase,all,match}=findBoundArchive(base,currentRoot);
  const candidate=validateRelocationCandidate(checkedBase,all,match,candidateRoot);
  const r=await reviewRelocation(match.profile,candidate,signal);
  return {...r,message:`${r.verified} verified, ${r.absent} previously removed or missing, ${r.additional} other files. Binding unchanged.`};
}

export async function locateArchiveApply(base,currentRoot,candidateRoot,expectedToken,signal){
  if(typeof expectedToken!=='string'||!/^[0-9a-f]{64}$/.test(expectedToken))throw Error('Review again');
  const {base:checkedBase,all,match}=findBoundArchive(base,currentRoot);
  const candidate=validateRelocationCandidate(checkedBase,all,match,candidateRoot);
  const release=acquireArchiveLock(match.profile,'relocation');
  try{
    const fresh=await reviewRelocation(match.profile,candidate,signal);
    if(fresh.token!==expectedToken)throw Error('Archive changed during review. Review again.');
    signal?.throwIfAborted();
    const hdb=new DatabaseSync(historyPath(match.profile));
    try{
      hdb.exec('BEGIN IMMEDIATE');
      hdb.exec('CREATE TABLE IF NOT EXISTS root_aliases(role TEXT NOT NULL,old_path TEXT COLLATE NOCASE NOT NULL,PRIMARY KEY(role,old_path)) STRICT');
      hdb.prepare("INSERT OR IGNORE INTO root_aliases(role,old_path) VALUES('archive',?)").run(fresh.current);
      if(hdb.prepare("UPDATE roots SET path=? WHERE role='archive' AND path=?").run(fresh.candidate,fresh.current).changes!==1)throw Error('Stale binding');
      verifyMovedDirectory(hdb,fresh.current,fresh.candidate);
      hdb.exec('COMMIT');
    }finally{hdb.close()}
    if(match.slot){
      const cdb=catalog(checkedBase,true);
      try{
        cdb.exec('BEGIN IMMEDIATE');
        if(cdb.prepare("UPDATE destinations SET path=? WHERE id=? AND role='archive' AND path=?").run(fresh.candidate,Number(match.slot),fresh.current).changes!==1)throw Error('Stale destination catalog');
        cdb.exec('COMMIT');
      }finally{cdb.close()}
    }
    return {current:fresh.current,candidate:fresh.candidate,verified:fresh.verified,absent:fresh.absent,additional:fresh.additional,message:'Archive folder updated.'};
  }finally{release()}
}
