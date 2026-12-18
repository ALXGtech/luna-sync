import {DatabaseSync,type SQLOutputValue} from 'node:sqlite';
import {lstatSync} from 'node:fs';
import {join} from 'node:path';
import {checkedDir,disjoint} from './library.mts';
import {eligible} from './index.mts';
import {directory} from './source.mts';
import {inspectNew} from './inspect-new.mts';

export async function verifyLocalClaim<T>(profile:string,job:Record<string,SQLOutputValue>,commit:(bytes:number,hash:string)=>T){
  const {role,root,name,media,source,version}=job;
  if(role!=='archive'||typeof root!=='string'||typeof name!=='string'||!eligible(name)||typeof media!=='string'||!media.trim()||
    source!==directory+name||job.targetKey!==name.normalize('NFKC').toLowerCase()||typeof version!=='string'||!/^[a-f0-9]{64}$/.test(version))throw Error('Invalid queue pins');
  disjoint(root,profile);if(checkedDir(root)!==root)throw Error('Archive moved');
  const history=join(checkedDir(profile),'history.sqlite'),st=lstatSync(history);
  if(!st.isFile()||st.nlink!==1||['-journal','-wal','-shm'].some(s=>lstatSync(history+s,{throwIfNoEntry:false})))throw Error('Unsafe or busy history');
  const db=new DatabaseSync(history,{readOnly:true});
  try{
    db.exec('BEGIN');
    if(db.prepare('PRAGMA journal_mode').get()?.journal_mode!=='delete')throw Error('Unsupported history mode');
    const bindings=db.prepare('SELECT path FROM roots WHERE role=?').all(role);
    if(bindings.length!==1||bindings[0].path!==root)throw Error('Archive binding mismatch');
    const rows=db.prepare('SELECT * FROM receipts WHERE role=? AND (name=? COLLATE NOCASE OR (media=? AND source=?))').all(role,name,media,source);
    const r=rows[0];if(rows.length!==1||r.name!==name||r.media!==media||r.source!==source||r.sha256!==version||
      typeof r.bytes!=='number'||!Number.isSafeInteger(r.bytes)||r.bytes<=0)throw Error('Exact pinned receipt unavailable');
    const path=join(root,name),before=lstatSync(path,{bigint:true});
    if(!before.isFile()||before.nlink!==1n||before.size!==BigInt(r.bytes))throw Error('Unsafe or changed final');
    // Recovery needs a fresh hash even if an earlier inspection cached this candidate.
    // Its archive search can find moved files; accept only the exact root-relative leaf.
    const scan=await inspectNew({state:'ready',names:[name]},media,profile,root,true),row=scan.rows[0];
    const after=lstatSync(path,{bigint:true});
    if(scan.root!==root||row?.state!=='Matches receipt'||row.paths.length!==1||row.paths[0]!==name||
      !after.isFile()||after.nlink!==1n||after.ino!==before.ino||after.dev!==before.dev||after.size!==before.size||
      after.ctimeNs!==before.ctimeNs||after.mtimeNs!==before.mtimeNs)throw Error('Final verification failed');
    return commit(r.bytes,version); // Rollback-mode history read lock held through queue commit.
  }finally{db.close()}
}
