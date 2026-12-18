import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {readdirSync} from 'node:fs';
import {join} from 'node:path';
import type {openLibrary} from './library.mts';
import {publicationId} from './resume.mts';
import {partialGuardPath} from './partial-guard.mts';
import {checkWriterTarget} from './archive-writer.mts';

function exact(dir:string,leaf:string){
 const matches=readdirSync(dir).filter(n=>n.toLowerCase()===leaf.toLowerCase());
 return matches.length===1&&matches[0]===leaf;
}
export async function receiptPublished(lib:ReturnType<typeof openLibrary>,origin:string,media:string,name:string){
 checkWriterTarget(lib.profile,lib.root);
 const target=join(lib.root,name).toLowerCase(),journal=lib.journal(target),j=journal.load();
 if(j?.publication!==1||j.pending||lib.hasReceipt(name)||j.origin!==origin||j.media!==media||j.name!==name||j.id!==publicationId(lib,origin,media,name)||
    !Number.isSafeInteger(j.size)||j.size<=0||j.offset!==j.size||!/^[a-f0-9]{64}$/.test(j.sha256)||![j.file,j.parent].every(v=>/^\d+:[1-9]\d*$/.test(v)))throw Error('conflict');
 if(journal.hasOtherClaim(j.id,j.file))throw Error('conflict');
 const child=spawn(partialGuardPath,[lib.root,j.id,name,j.file,String(j.size),j.sha256,'published',j.parent,lib.profile],{windowsHide:true,stdio:['pipe','pipe','ignore']});
 const closed=once(child,'close');closed.catch(()=>{});
 const lines=createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]();
 try{
  if((await lines.next()).value!=='verified'||!exact(lib.root,name)||!exact(lib.root,'.luna-import')||!exact(join(lib.root,'.luna-import'),j.id+'.part'))throw Error('conflict');
   checkWriterTarget(lib.profile,lib.root);
   try{lib.record(media,name,j.size,j.sha256)}catch(e){throw Error('unclaimed-copy: receipt failed',{cause:e})}
  child.stdin.end('receipted\n');if((await closed)[0]!==0)throw Error('Receipt saved; temporary cleanup incomplete');
  journal.clear();return {state:'verified',path:join(lib.root,name),bytes:j.size,sha256:j.sha256};
 }finally{if(!child.stdin.writableEnded)child.stdin.end();await closed}
}
