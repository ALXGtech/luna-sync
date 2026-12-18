import {DatabaseSync} from 'node:sqlite';
import {lstatSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join,relative,sep} from 'node:path';
import {checkedDir,digest,disjoint,historyPath} from './library.mts';
import {listJobs} from './downloads-queue.mts';

import {marker,verifyDirectory} from './archive-identity.mts';
export {marker} from './archive-identity.mts';
const lower=(v:string)=>v.toLowerCase();
const spellingKey=(v:string)=>lower(v.normalize('NFC'));
export function verifyMovedDirectory(db:DatabaseSync,current:string,candidate:string){
 const id=verifyDirectory(db,candidate);
 if(lstatSync(current,{throwIfNoEntry:false}))throw Error('Current archive still exists');
 return id;
}
export async function review(profile:string,candidate:string,signal?:AbortSignal){
 signal?.throwIfAborted();disjoint(profile,candidate);
 const db=new DatabaseSync(historyPath(profile),{readOnly:true});
 try{
  db.exec('BEGIN');
  const has=(table:string)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table);
  const roots=db.prepare('SELECT role,path FROM roots').all();
  const current=roots.find(r=>r.role==='archive')?.path;
  if(typeof current!=='string')throw Error('No archive binding');
  candidate=checkedDir(candidate);disjoint(checkedDir(profile),candidate);
  for(const r of roots)disjoint(String(r.path),candidate);
  const blocked=listJobs(profile).filter(j=>j.role==='archive'&&lower(String(j.root))===lower(current)&&j.state!=='Verified');
  if(blocked.length)throw Error(`${blocked.length} unfinished archive jobs. Open Downloads.`);
  if(has('partials')&&db.prepare('SELECT target FROM partials').all().some(r=>lower(String(r.target)).startsWith(lower(current+sep))))throw Error('Archive has partial downloads or pending cleanup');
  const id=verifyMovedDirectory(db,current,candidate);
  const receipts=db.prepare("SELECT * FROM receipts WHERE role='archive' ORDER BY name").all();
  const pending=new Map(receipts.map(r=>[spellingKey(String(r.name)),r]));
  if(pending.size!==receipts.length)throw Error('Ambiguous archive receipt names');
  const snapshot=createHash('sha256');
  const add=(data:unknown)=>snapshot.update(JSON.stringify(data)+'\n');
  add([profile,current,candidate,id,receipts]);let verified=0,additional=0;
   async function scan(dir:string){
    // Compare spellings only to reject ambiguity. Never normalize a path used for I/O.
    const siblings=new Set<string>();
    for(const leaf of readdirSync(dir).sort()){
     signal?.throwIfAborted();const path=join(dir,leaf),key=relative(candidate,path);
     const spelling=spellingKey(leaf);
     if(siblings.has(spelling))throw Error('Ambiguous archive names: '+key);
     siblings.add(spelling);
    if(key===marker)continue;
    const stat=lstatSync(path);if(stat.isSymbolicLink())throw Error('Redirected archive entry');
    if(lower(key)==='.luna-import'&&(!stat.isDirectory()||readdirSync(path).length))throw Error('Unresolved partial storage');
     const receiptKey=spellingKey(key),receipt=pending.get(receiptKey);
    if(stat.isDirectory()){if(receipt)throw Error('Receipt path is a directory');add(['directory',key]);await scan(path);continue}
    if(!stat.isFile()||stat.nlink!==1)throw Error('Unsupported archive entry');
    const sha=await digest(path,signal);add([key,stat.size,sha]);
     if(receipt){if(receipt.name!==key||receipt.bytes!==stat.size||receipt.sha256!==sha)throw Error('Receipt mismatch: '+key);pending.delete(receiptKey);verified++}
    else additional++;
   }
  }
  await scan(candidate);signal?.throwIfAborted();
  return {current,candidate,verified,additional,absent:pending.size,token:snapshot.digest('hex')};
 }finally{db.close()}
}
