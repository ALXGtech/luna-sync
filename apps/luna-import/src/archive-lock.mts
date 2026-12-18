import {DatabaseSync} from 'node:sqlite';
import {lstatSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {historyPath} from './library.mts';

// Separate rollback-mode database: shared read transactions coexist with queue
// and history writes. Never unlink/replace it, or key it by movable root path.
export function acquireArchiveLock(profile:string,mode:'mutation'|'relocation'){
  if(mode!=='mutation'&&mode!=='relocation')throw Error('Invalid archive lock mode');
  const path=join(dirname(historyPath(profile)),'archive-lock.sqlite');
  for(const suffix of ['','-journal','-wal','-shm']){
    const st=lstatSync(path+suffix,{throwIfNoEntry:false});
    if(st&&(!st.isFile()||st.nlink!==1))throw Error('Unsafe archive lock');
  }
  const db=new DatabaseSync(path);
  try{
    db.exec('PRAGMA busy_timeout=0');
    if(db.prepare('PRAGMA journal_mode').get()?.journal_mode!=='delete')throw Error('Unsupported archive lock journal');
    db.exec(mode==='mutation'?'BEGIN':'BEGIN EXCLUSIVE');
    db.prepare('SELECT count(*) FROM sqlite_schema').get(); // BEGIN alone takes no shared lock.
    return ()=>db.close();
  }catch(e){db.close();if((e as {errcode?:number}).errcode===5)throw Error('Archive busy. Retry after the current operation.',{cause:e});throw e}
}
