import {DatabaseSync} from 'node:sqlite';
import {createReadStream,lstatSync,realpathSync,readdirSync} from 'node:fs';
import {dirname,join,resolve,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {original} from './index.mts';
import {directory} from './source.mts';
import {acquireArchiveLock} from './archive-lock.mts';
import {archiveMetadataWrite,checkWriterTarget} from './archive-writer.mts';

function local(p:string){if(!/^[a-z]:[\\/]/i.test(p)||p.slice(2).includes(':'))throw Error('invalid-local-path');return resolve(p)}
export function disjoint(a:string,b:string){
 a=local(a).toLowerCase();b=local(b).toLowerCase();
 if(a===b||a.startsWith(join(b,sep))||b.startsWith(join(a,sep)))throw Error('overlap');
}
export function checkedDir(p:string){
 for(let part=p;;part=dirname(part)){
   const stat=lstatSync(part);if(stat.isSymbolicLink()||!stat.isDirectory())throw Error('unknown');
   if(dirname(part)===part)break;
 }
 return realpathSync.native(p);
}
export async function digest(path:string,signal?:AbortSignal){const h=createHash('sha256');for await(const chunk of createReadStream(path,{signal}))h.update(chunk);return h.digest('hex')}
export function historyPath(profile:string){
 const path=join(checkedDir(local(profile)),'history.sqlite');
 for(const suffix of ['','-journal','-wal','-shm']){const st=lstatSync(path+suffix,{throwIfNoEntry:false});if(st&&(!st.isFile()||st.isSymbolicLink()||st.nlink!==1))throw Error('unknown')}
 return path;
}
export function openLibrary(profile:string,role:string,root:string,existing=false){
 const release=role==='archive'&&!existing?acquireArchiveLock(profile,'mutation'):undefined;
 try{return openBoundLibrary(profile,role,root,existing)}finally{release?.()}
}
function openBoundLibrary(profile:string,role:string,root:string,existing:boolean){
 if(!['work','archive'].includes(role))throw Error('invalid-role');
 root=local(root);profile=local(profile);disjoint(profile,root);
 try {profile=checkedDir(profile);root=checkedDir(root)} catch {throw Error('unknown')}
 disjoint(profile,root);
  const dbPath=historyPath(profile);
  if(existing&&!lstatSync(dbPath,{throwIfNoEntry:false}))throw Error('trial-history-unavailable');
   const db=new DatabaseSync(dbPath);
 try{
     db.exec('PRAGMA busy_timeout=5000');
     if(!existing)db.exec(`BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS roots(role TEXT PRIMARY KEY,path TEXT NOT NULL);
     CREATE TABLE IF NOT EXISTS receipts(role TEXT,media TEXT,source TEXT,name TEXT COLLATE NOCASE,bytes INTEGER,sha256 TEXT,PRIMARY KEY(role,media,source),UNIQUE(role,name));`);
   for(const row of db.prepare('SELECT * FROM roots').all()){
     if(row.role!==role)disjoint(String(row.path),root);
     else if(String(row.path).toLowerCase()!==root.toLowerCase())throw Error('root-mismatch');
   }
    if(existing){if(!db.prepare('SELECT 1 FROM roots WHERE role=?').get(role))throw Error('trial-history-unavailable')}
     else {db.prepare('INSERT OR IGNORE INTO roots VALUES(?,?)').run(role,root);db.exec('COMMIT')}
 }catch(e){db.close();throw e}
 function validate(media:string,name:string){if(!media||!original(name))throw Error('invalid-selection')}
  function receipt(media:string,name:string){return db.prepare('SELECT bytes,sha256 FROM receipts WHERE role=? AND media=? AND source=? AND name=?').get(role,media,directory+name,name)}
    function mutate<T>(write:()=>T){return role==='archive'?archiveMetadataWrite(profile,root,write):write()}
    function journal(target:string){
      if(role!=='archive'||dirname(target).toLowerCase()!==root.toLowerCase())throw Error('Invalid archive journal target');
      const exists=()=>db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='partials'").get();
      const schema='CREATE TABLE IF NOT EXISTS partials(target TEXT PRIMARY KEY, checkpoint TEXT NOT NULL)';
     return {
        load(){const row=exists()&&db.prepare('SELECT checkpoint FROM partials WHERE target=?').get(target);return row?JSON.parse(String(row.checkpoint)):undefined},
        // Compare all claims in history without opening or mutating a foreign target.
        hasOtherClaim(id:string,file:string){return !!db.prepare(`SELECT 1 FROM partials WHERE target<>?
          AND (json_extract(checkpoint,'$.id')=? OR json_extract(checkpoint,'$.file')=?) LIMIT 1`).get(target,id,file)},
        async initialize(create:()=>Promise<object>){
          checkWriterTarget(profile,root);
          // Reserve the initial insert through commit. Use a private connection so
          // unrelated work cannot join this transaction during file creation.
           const first=new DatabaseSync(historyPath(profile));
           try{
             first.exec('PRAGMA busy_timeout=5000');
            first.exec('BEGIN EXCLUSIVE');first.exec(schema);
            if(first.prepare('SELECT 1 FROM partials WHERE target=?').get(target))throw Error('Target already reserved');
            const insert=first.prepare('INSERT INTO partials VALUES(?,?)');
            insert.run(target,JSON.stringify(await create()));first.exec('COMMIT');
          }finally{first.close()}
        },
        save(state:object){mutate(()=>{if(!exists())db.exec(schema);db.prepare('INSERT OR REPLACE INTO partials VALUES(?,?)').run(target,JSON.stringify(state))})},
        clear(){mutate(()=>{if(exists())db.prepare('DELETE FROM partials WHERE target=?').run(target)})}
     };
   }
    function targets(){return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='partials'").get()?db.prepare('SELECT target FROM partials').all().map(r=>String(r.target)):[]}
     return {profile,root,role,journal,targets,hasReceipt:(name:string)=>!!db.prepare('SELECT 1 FROM receipts WHERE role=? AND name=?').get(role,name),close:()=>db.close(),receipt,
     async inspect(media:string,name:string,onDigest?:()=>void){
     validate(media,name);
     const row=db.prepare('SELECT * FROM receipts WHERE role=? AND name=?').get(role,name);
     try{
       checkedDir(root);const leaf=readdirSync(root).find(n=>n.toLowerCase()===name.toLowerCase());
       if(row&&(row.media!==media||row.source!==directory+name))return 'conflict';
       if(!leaf)return row?'previously-removed':'new';
       const path=join(root,leaf),st=lstatSync(path);
       if(st.isSymbolicLink()||!st.isFile())return 'unknown';
        if(!row||leaf!==name||st.size!==row.bytes)return 'conflict';
        onDigest?.();return await digest(path)===row.sha256?'verified':'conflict';
     }catch{return 'unknown'}
   },
   record(media:string,name:string,bytes:number,sha256:string){validate(media,name);
     // A single SQLite INSERT is an atomic transaction.
      mutate(()=>db.prepare('INSERT INTO receipts VALUES(?,?,?,?,?,?)').run(role,media,directory+name,name,bytes,sha256));
   }
 };
}
