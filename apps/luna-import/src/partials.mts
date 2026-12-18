import {lstatSync,unlinkSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {basename,dirname,join} from 'node:path';
import {eligible} from './index.mts';
import {checkOrigin,directory} from './source.mts';
import type {openLibrary} from './library.mts';
import {withTarget} from './resume.mts';
import {partialGuardPath} from './partial-guard.mts';
import {checkWriterTarget,withArchiveWriter} from './archive-writer.mts';
import {openQueue} from './downloads-queue.mts';

type Library=ReturnType<typeof openLibrary>;
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const hex=/^[a-f0-9]{64}$/;
type ReviewOptions={now?:number,allowVerificationStage?:boolean};
type QueueSnapshot=ReadonlySet<string>|undefined;
// A target reservation protects every version of the partial, even if the
// job is paused or the source binding differs. A missing DB proves nothing.
function queueSnapshot(lib:Library):QueueSnapshot{
 const db=openQueue(lib.profile,'read');if(!db)return undefined;
 try{return new Set(db.prepare("SELECT targetKey FROM jobs WHERE role='archive' AND root=? COLLATE NOCASE").all(lib.root).map(j=>String(j.targetKey)))}
 finally{db.close()}
}
const weekMs=7*24*60*60*1000;

// Windows FILETIME is in 100 ns ticks since 1601. Use the later of metadata
// change and write time from the pinned file, never a second path lookup.
function activityMs(change?:string,write?:string){
 if(!change||!write)return undefined;
 const c=BigInt(change),w=BigInt(write),epoch=116444736000000000n;
 if(c<epoch||w<epoch)return undefined;
 const ms=Number(((c>w?c:w)-epoch)/10000n);
 return Number.isSafeInteger(ms)?ms:undefined;
}
async function visit(lib:Library,target:string,confirm?:string,review:ReviewOptions & {reserved?:QueueSnapshot}={},authorize?:(bytes:number,token:string)=>Promise<boolean>){
 checkWriterTarget(lib.profile,lib.root);
 const journal=lib.journal(target),j=journal.load(),leaf=basename(target);
 if(!j||!eligible(leaf)||target!==join(lib.root,leaf).toLowerCase()||!hex.test(j.id)||!hex.test(j.sha256)||!/^\d+:[1-9]\d*$/.test(j.file)||!Number.isSafeInteger(j.size)||!Number.isSafeInteger(j.offset)||j.offset<0||(review.allowVerificationStage?j.offset>j.size:j.offset>=j.size))throw Error('Invalid or verification-stage journal');
 const version=JSON.parse(j.version);if(!Array.isArray(version)||version.length!==2||version.some(v=>v!==null&&typeof v!=='string'))throw Error('Invalid source version');
 const legacy=j.name===undefined&&j.media===undefined&&j.origin===undefined&&j.parent===undefined;
 const media=legacy?'luna-internal':j.media,origin=legacy?'http://192.168.42.1':j.origin;
 checkOrigin(origin);if(typeof media!=='string'||!media||(!legacy&&!/^\d+:[1-9]\d*$/.test(j.parent)))throw Error('Invalid journal binding');
 const names=legacy?[leaf,leaf.toUpperCase(),leaf.slice(0,-4).toUpperCase()+'.mp4', 'VID_'+leaf.slice(4)]:[j.name];
 const name=names.find(n=>typeof n==='string'&&eligible(n)&&n.toLowerCase()===leaf&&hash(['archive',lib.root.toLowerCase(),origin,media,directory+n])===j.id);
 if(!name||lib.hasReceipt(name))throw Error('Foreign journal or completed import');
 if(journal.hasOtherClaim(j.id,j.file))throw Error('Ambiguous journal ownership');
 const child=spawn(partialGuardPath,[lib.root,j.id,name,j.file,String(j.offset),j.sha256,lib.profile],{windowsHide:true,stdio:['pipe','pipe','ignore']});
 const closed=once(child,'close');closed.catch(()=>{});
 const lines=createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]();
 try{
  const snapshot=(await lines.next()).value??'';
  const match=/^(\d+:\d+) (absent|\d+)(?: (\d+) (\d+))?$/.exec(snapshot);
  if(!match)throw Error('Not checked: unavailable, locked, redirected, published or foreign file');
  const absent=match[2]==='absent', bytes=absent?0:Number(match[2]);
  if((legacy?absent:match[1]!==j.parent)||!Number.isSafeInteger(bytes)||(!absent&&(bytes<j.offset||(review.allowVerificationStage?bytes>j.size:bytes>=j.size))))throw Error('Ambiguous directory, length or verification stage');
   const reserved=confirm===undefined?review.reserved:queueSnapshot(lib);
   const claimed=reserved?.has(name.normalize('NFKC').toLowerCase());
   const token=hash([target,j,snapshot,claimed]),state=j.pending?'Cleanup pending':absent?'Already absent':'Retained';
    if(authorize){if(!await authorize(bytes,token))return {state:'kept'};}
   else if(confirm===undefined){
    const lastActivityMs=activityMs(match[3],match[4]),now=review.now??Date.now();
    const suggested=!legacy&&state==='Retained'&&lastActivityMs!==undefined&&Number.isSafeInteger(now)&&
      now-lastActivityMs>weekMs&&claimed===false;
    return {name,path:join(lib.root,'.luna-import',j.id+'.part'),bytes,state,token,lastActivityMs,suggested};
   }
   if(!authorize&&confirm!==token)throw Error('Snapshot changed. Review again.');
   checkWriterTarget(lib.profile,lib.root);
  journal.save({...j,origin,media,name,parent:match[1],pending:true});
  child.stdin.end('discard\n');const outcome=(await lines.next()).value;
  if((await closed)[0]!==0||outcome!==(absent?'absent':'removed'))throw Error('Cleanup pending: removal not confirmed');
   checkWriterTarget(lib.profile,lib.root);
   journal.clear();return {state:absent?'already absent':'discarded',releasedBytes:bytes,name};
 }finally{if(!child.stdin.writableEnded)child.stdin.end();await closed}
}
export async function manage(lib:Library,name?:string,confirm?:string){
 if(name===undefined)return reviewPartials(lib);
 return withArchiveWriter(lib.profile,async()=>{
   checkWriterTarget(lib.profile,lib.root);
   if(!eligible(name)||!hex.test(confirm??''))throw Error('Review and confirm one snapshot');
   const target=join(lib.root,name).toLowerCase();if(!lib.targets().includes(target))throw Error('No matching journal');
   return withTarget(target,()=>visit(lib,target,confirm));
 });
}
// Called before the refusing importer releases its archive writer lease.
export async function restartSnapshot(lib:Library,origin:string,media:string,name:string){
 const target=join(lib.root,name).toLowerCase();
 return withTarget(target,async()=>{
  const j=lib.journal(target).load(),reserved=queueSnapshot(lib);
  if(!j||j.origin!==origin||j.media!==media||j.name!==name||j.pending||reserved?.has(name.toLowerCase()))return;
  const row=await visit(lib,target,undefined,{reserved});
  if(row.state==='Retained'&&row.token)return {name,bytes:row.bytes,version:j.version,token:row.token};
 });
}
// Keep the checked file pinned until the entire queue decision is durable.
// Cancellation discards bytes instead of resuming them, so verify NTFS directory
// and file identity (dev:ino, nlink===1, no symlinks, size, timestamps) without
// hashing multi-GB .part contents twice.
function statPinnedPart(root:string,id:string,expectedParent:string|undefined,expectedFile:string){
 const partDir=join(root,'.luna-import'),partPath=join(partDir,id+'.part');
 const dirSt=lstatSync(partDir,{bigint:true,throwIfNoEntry:false});
 const dirPin=dirSt&&dirSt.isDirectory()&&!dirSt.isSymbolicLink()?`${dirSt.dev}:${dirSt.ino}`:null;
 const parentOk=Boolean(dirPin&&(!expectedParent||dirPin===expectedParent));
 const partSt=parentOk?lstatSync(partPath,{bigint:true,throwIfNoEntry:false}):undefined;
 const filePin=partSt&&partSt.isFile()&&!partSt.isSymbolicLink()&&partSt.nlink===1n?`${partSt.dev}:${partSt.ino}`:null;
 const matched=Boolean(parentOk&&filePin&&filePin===expectedFile);
 return {partDir,partPath,dirPin,parentOk,partSt,filePin,matched};
}
function samePinnedStat(partPath:string,filePin:string,before:NonNullable<ReturnType<typeof lstatSync>>){
 const again=lstatSync(partPath,{bigint:true,throwIfNoEntry:false});
 return Boolean(again&&again.isFile()&&!again.isSymbolicLink()&&again.nlink===1n&&
  `${again.dev}:${again.ino}`===filePin&&again.size===before.size&&
  again.mtimeNs===before.mtimeNs&&again.ctimeNs===before.ctimeNs);
}
export async function withCancellationPart(lib:Library,job:any,authorize:(bytes:number,token:string)=>Promise<boolean>){
 const target=join(lib.root,job.name).toLowerCase();
 return withTarget(target,async()=>{
  checkWriterTarget(lib.profile,lib.root);
  const journal=lib.journal(target),j=journal.load();
  if(!j){
   if(job.cleanupPending||job.failedCancel||job.allowCompletedFinal){await authorize(0,'absent');return {state:'already absent',releasedBytes:0,name:job.name}}
   throw Error('Transfer checkpoint changed');
  }
  const finalExists=lib.hasReceipt(j.name)||!!lstatSync(join(lib.root,j.name),{throwIfNoEntry:false});
  if(job.failedCancel||(job.allowCompletedFinal&&finalExists)){
   // Cleanup of a failed job or a paused job whose final copy already exists:
   // verify ownership of any leftover .part file, NEVER touch the final original.
   const owns=j.name===job.name&&j.media===job.media&&directory+j.name===job.source&&(!job.cameraOrigin||j.origin===job.cameraOrigin);
   if(!owns){await authorize(0,'unowned');return {state:'kept',releasedBytes:0,name:job.name}}
   const pinned=statPinnedPart(lib.root,j.id,j.parent,j.file);
   if(pinned.partSt&&!pinned.matched)throw Error('Not checked: unavailable, locked, redirected, published or foreign file');
   const removable=Boolean(pinned.matched&&!journal.hasOtherClaim(j.id,j.file));
   const bytes=removable?Number(pinned.partSt!.size):0;
   const stampToken=removable?`${pinned.filePin}:${pinned.partSt!.size}:${pinned.partSt!.mtimeNs}:${pinned.partSt!.ctimeNs}`:'absent';
   const token=hash([target,j.id,stampToken,finalExists]);
   if(!await authorize(bytes,token))return {state:'kept'};
   checkWriterTarget(lib.profile,lib.root);
   if(removable){
    if(!samePinnedStat(pinned.partPath,pinned.filePin!,pinned.partSt!))throw Error('Cleanup pending: removal not confirmed');
    unlinkSync(pinned.partPath);
   }
   if(!finalExists||!j.publication||removable||!pinned.partSt)journal.clear();
   return {state:removable?'discarded':'already absent',releasedBytes:bytes,name:job.name};
  }
  if((j.pending&&!job.cleanupPending)||j.name!==job.name||j.origin!==job.cameraOrigin||j.media!==job.media||j.version!==job.version||j.size!==job.sourceBytes||j.offset!==job.checkpoint||directory+j.name!==job.source)throw Error('Transfer checkpoint changed');
  if(finalExists)throw Error('Foreign journal or completed import');
  if(journal.hasOtherClaim(j.id,j.file))throw Error('Ambiguous journal ownership');
  const pinned=statPinnedPart(lib.root,j.id,j.parent,j.file);
  if(!pinned.parentOk)throw Error('Not checked: unavailable, locked, redirected, published or foreign file');
  const absent=!pinned.partSt;
  if(!absent&&!pinned.matched)throw Error('Not checked: unavailable, locked, redirected, published or foreign file');
  const bytes=absent?0:Number(pinned.partSt!.size);
  if(!Number.isSafeInteger(bytes)||(!absent&&(bytes<j.offset||bytes>=j.size)))throw Error('Ambiguous directory, length or verification stage');
  const stampToken=absent?`${pinned.dirPin}:absent`:`${pinned.dirPin}:${pinned.filePin}:${pinned.partSt!.size}:${pinned.partSt!.mtimeNs}:${pinned.partSt!.ctimeNs}`;
  const token=hash([target,j,stampToken]);
  if(!await authorize(bytes,token))return {state:'kept'};
  checkWriterTarget(lib.profile,lib.root);
  journal.save({...j,pending:true});
  if(!absent){
   if(!samePinnedStat(pinned.partPath,pinned.filePin!,pinned.partSt!))throw Error('Cleanup pending: removal not confirmed');
   unlinkSync(pinned.partPath);
  }
  checkWriterTarget(lib.profile,lib.root);
  journal.clear();
  return {state:absent?'already absent':'discarded',releasedBytes:bytes,name:job.name};
 });
}

export async function reviewPartials(lib:Library,review:ReviewOptions={}){
  return withArchiveWriter(lib.profile,async()=>{
   const rows=[];
   let reserved:QueueSnapshot,queueUnavailable=false;
   try{reserved=queueSnapshot(lib)}catch{queueUnavailable=true}
  for(const target of lib.targets()){if(dirname(target).toLowerCase()!==lib.root.toLowerCase())continue;
    try{
     if(queueUnavailable)throw Error('Not checked: queue unavailable');
     rows.push(await withTarget(target,()=>visit(lib,target,undefined,{now:review.now,reserved})))
    }catch(e){rows.push({name:basename(target),state:e.message.startsWith('Not checked:')?e.message:`Not checked: ${e.message}`,suggested:false,releasedBytes:0})}}
  return {state:'review',rows};
 });
}
