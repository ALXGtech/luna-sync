// The only writable adapter owns newly created directories. It accepts no caller paths.
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {historyPath,openLibrary} from './library.mts';
import {review,verifyMovedDirectory} from './relocation.mts';
import {directoryIdentity,enrollPinnedArchive} from './archive-identity.mts';
import {acquireArchiveLock} from './archive-lock.mts';

// Synthetic protocol inventory, owned by the fixture host, never by a session request.
// Exact match: a newer unqualified protocol is no safer than an older one.
export function sandbox(writerProtocols:()=>readonly number[]=()=>[2]){
 function requireCompatibleWriters(){
  const versions=writerProtocols();
  if(!versions.length||Array.from(versions).some(version=>version!==2))throw Error('Unsupported archive writer protocol');
 }
 const base=mkdtempSync(join(tmpdir(),'luna-relocation-')),profile=join(base,'profile'),archive=join(base,'archive'),moved=join(base,'moved');
 mkdirSync(profile);mkdirSync(archive);
 openLibrary(profile,'archive',archive).close();
 function withDb<T>(run:(db:DatabaseSync)=>T){const db=new DatabaseSync(historyPath(profile));try{return run(db)}finally{db.close()}}
 const bound=()=>withDb(db=>db.prepare("SELECT path FROM roots WHERE role='archive'").get()!.path);
 const original=directoryIdentity(archive);
 const initialize=()=>{requireCompatibleWriters();return enrollPinnedArchive(profile,archive,original)};
  async function confirm(previous:Awaited<ReturnType<typeof review>>,signal?:AbortSignal,checkpoint?:(phase:'beforeCommit'|'atCommit'|'afterCommit')=>void){
  const release=acquireArchiveLock(profile,'relocation');
   try{
    requireCompatibleWriters();
   const fresh=await review(profile,moved,signal);if(previous.token!==fresh.token)throw Error('Review again');
   signal?.throwIfAborted();withDb(db=>{
    db.exec('BEGIN IMMEDIATE');
    if(db.prepare("UPDATE roots SET path=? WHERE role='archive' AND path=?").run(moved,archive).changes!==1)throw Error('Stale binding');
    checkpoint?.('beforeCommit');
    // Hashing yields; recheck the filesystem before making the new binding visible.
     verifyMovedDirectory(db,archive,moved);
      checkpoint?.('atCommit'); // Fault boundary after final validation, still inside the transaction.
     requireCompatibleWriters();
    db.exec('COMMIT');checkpoint?.('afterCommit');
   });
  }finally{release()}
 }
 return {profile,archive,moved,bound,initialize,confirm,close:()=>rmSync(base,{recursive:true,force:true})};
}
