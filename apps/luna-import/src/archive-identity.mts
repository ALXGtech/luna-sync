import {randomUUID} from 'node:crypto';
import {lstatSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {checkedDir,historyPath} from './library.mts';
import {acquireArchiveLock} from './archive-lock.mts';
export const marker='.luna-archive-id';
export function directoryIdentity(path:string){
 const st=lstatSync(checkedDir(path),{bigint:true});
 if(!st.isDirectory()||st.ino===0n)throw Error('Archive directory identity unavailable');
 return `${st.dev}:${st.ino}:${st.birthtimeNs}`;
}

// Read from the caller's history snapshot. For writers, root must first match
// the active roots row; Locate instead checks the already moved directory.
export function verifyDirectory(db:DatabaseSync,root:string){
 const has=(name:string)=>db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
 const id=has('library_ids')&&db.prepare("SELECT id FROM library_ids WHERE role='archive'").get()?.id;
 if(typeof id!=='string'||!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id))throw Error('Return the legacy archive to its trusted path to initialize its identity');
 const file=join(checkedDir(root),marker),st=lstatSync(file,{throwIfNoEntry:false});
 if(!st?.isFile()||st.nlink!==1||st.size!==36||readFileSync(file,'utf8')!==id)throw Error('Archive identity does not match');
 const pin=has('archive_enrollment')&&db.prepare("SELECT physical FROM archive_enrollment WHERE role='archive' AND id=?").get(id);
 if(!pin||pin.physical!==directoryIdentity(root))throw Error('Archive directory identity does not match');
 return id;
}

export function archivePin(profile:string,archive:string){
 const root=checkedDir(archive),db=new DatabaseSync(historyPath(profile),{readOnly:true});
 try{
  db.exec('BEGIN');
  if(String(db.prepare("SELECT path FROM roots WHERE role='archive'").get()?.path).toLowerCase()!==root.toLowerCase())throw Error('Folder unavailable');
  const enrolled=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name IN ('library_ids','archive_enrollment')").get();
  const id=enrolled||lstatSync(join(root,marker),{throwIfNoEntry:false})?verifyDirectory(db,root):null;
  return JSON.stringify([root,directoryIdentity(root),id]);
 }finally{db.close()}
}

// Caller supplies the physical pin from trusted binding time, never from Locate.
// Only the private fixture adapter provisions identities. No live CLI entry.
export function enrollPinnedArchive(profile:string,archive:string,original:string,checkpoint?:(phase:'intent'|'marker')=>void){
 const release=acquireArchiveLock(profile,'relocation');
 try{
  const db=new DatabaseSync(historyPath(profile));
  try{
   db.exec('BEGIN IMMEDIATE');
   if(db.prepare("SELECT path FROM roots WHERE role='archive'").get()?.path!==archive||directoryIdentity(archive)!==original)throw Error('Wrong trusted path');
   const file=join(checkedDir(archive),marker);
   db.exec(`CREATE TABLE IF NOT EXISTS library_ids(role TEXT PRIMARY KEY,id TEXT UNIQUE NOT NULL);
    CREATE TABLE IF NOT EXISTS archive_enrollment(role TEXT PRIMARY KEY,id TEXT UNIQUE NOT NULL,physical TEXT NOT NULL)`);
   const intent=db.prepare("SELECT * FROM archive_enrollment WHERE role='archive'").get();
   const active=db.prepare("SELECT id FROM library_ids WHERE role='archive'").get();
   const st=lstatSync(file,{throwIfNoEntry:false});
   if(!intent&&(st||active))throw Error('Untrusted existing identity');
   if(intent&&(intent.physical!==original||(active&&active.id!==intent.id)))throw Error('Enrollment conflict');
   const id=intent?String(intent.id):randomUUID();
   if(!intent)db.prepare("INSERT INTO archive_enrollment VALUES('archive',?,?)").run(id,original);
   db.exec('COMMIT');checkpoint?.('intent');
   if(st){if(!st.isFile()||st.nlink!==1||st.size!==36||readFileSync(file,'utf8')!==id)throw Error('Enrollment marker conflict')}
   else if(active)throw Error('Enrolled marker missing');
   else writeFileSync(file,id,{flag:'wx',flush:true});
   checkpoint?.('marker');
   if(!active)db.prepare("INSERT INTO library_ids VALUES('archive',?)").run(id);
  }finally{db.close()}
 }finally{release()}
}
