import {link,open,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {digest,type openLibrary} from './library.mts';
import {list,probeInfo,readFull,readRange} from './source.mts';
import {withTarget,archivePart} from './resume.mts';
import {withCatalogSession} from './catalog.mts';
import {receiptPublished} from './publication.mts';
import {withArchiveWriter,checkWriterTarget} from './archive-writer.mts';
import {ArchiveSpaceError,type VolumeStats} from './archive-space.mts';
import {directoryIdentity} from './archive-identity.mts';

export class ArchiveDestinationLost extends Error {
  constructor(){super('Return the original destination folder, then resume')}
}

const interval=250;
type Progress=(event:{phase:string;[field:string]:string|number|undefined})=>void;
export function transferSampler(total:number,last:number,previous=0){
 let mbps:number|undefined;
 return (bytes:number,now:number)=>{
   const dt=now-last;
   if(dt<interval&&bytes!==total)return;
   if(dt>=interval){const rate=(bytes-previous)/dt/1000;mbps=mbps===undefined?rate:(rate+mbps)/2}
   previous=bytes;last=now;
   return {phase:'transfer',bytes,total,mbps,etaSeconds:mbps&&bytes<total?(total-bytes)/1e6/mbps:undefined};
 };
}
function verification(phase:string,emit?:Progress){
 const start=performance.now();const tick=()=>emit?.({phase,elapsedMs:performance.now()-start});
 tick();const timer=emit?setInterval(tick,interval):undefined;
 return ()=>{clearInterval(timer);return performance.now()-start};
}
type Library=ReturnType<typeof openLibrary>;
async function checkExisting(origin:string,media:string,name:string,library:Library,emit?:Progress){
 let finish:(()=>number)|undefined,verificationMs:number|undefined,state;
 try{state=await library.inspect(media,name,()=>{finish=verification('local-verification',emit)})}
 finally{verificationMs=finish?.()}
 if(state==='verified')return {state,path:join(library.root,name),...library.receipt(media,name),skipped:true,verificationMs};
 if(state==='conflict'&&library.role==='archive'&&!library.hasReceipt(name)){
  const stop=verification('local-verification',emit);
  let recovered;try{recovered=await receiptPublished(library,origin,media,name)}finally{verificationMs=stop()}
  return {...recovered,recovered:true,verificationMs};
 }
 if(state!=='new')throw Error(state);
}
export async function importOne(origin:string,media:string,name:string,library:Library,emit?:Progress){
 const action=()=>importSelected(origin,media,name,library,emit);
  return library.role==='archive'?withArchiveWriter(library.profile,()=>{
   checkWriterTarget(library.profile,library.root);return withTarget(join(library.root,name),action);
  }):action();
}
async function importSelected(origin:string,media:string,name:string,library:Library,emit?:Progress){
 const existing=await checkExisting(origin,media,name,library,emit);if(existing)return existing;
 if(origin==='http://192.168.42.1')return withCatalogSession(async r=>{if(r.state!=='ready')throw Error(r.error);return importListed(origin,media,name,library,r.names,emit)});
 return importListed(origin,media,name,library,await list(origin),emit);
}
type CameraPhase={signal:AbortSignal; checkpoint?(offset:number):void; local():void};
// Caller holds the target lock and supplies the catalog from the current lease.
export async function importListed(origin:string,media:string,name:string,library:Library,names:string[],emit?:Progress,camera?:CameraPhase,pin?:{size:number,version:string},stats?:VolumeStats){
  const transfer=()=>transferListed(origin,media,name,library,names,emit,camera,pin,stats);
  try{return library.role==='archive'?await withArchiveWriter(library.profile,()=>{checkWriterTarget(library.profile,library.root);return transfer()}):await transfer()}catch(e){
  if(library.role==='archive'&&e?.code==='ENOSPC'&&!(e instanceof ArchiveSpaceError))throw new ArchiveSpaceError(undefined,{cause:e});
  throw e;
 }
}
async function transferListed(origin:string,media:string,name:string,library:Library,names:string[],emit?:Progress,camera?:CameraPhase,pin?:{size:number,version:string},stats?:VolumeStats){
  if(!names.includes(name))throw Error('not-listed');
  const existing=await checkExisting(origin,media,name,library,emit);if(existing)return existing;
 const path=join(library.root,name);
  const signal=camera?.signal;
  const physical=camera&&library.role==='archive'?directoryIdentity(library.root):null;
  function requireOriginal(){
    if(physical===null)return;
    try{if(directoryIdentity(library.root)===physical)return}catch{/* The bound path is unavailable. */}
    throw new ArchiveDestinationLost();
  }
  const job=library.role==='archive'?await archivePart(library,origin,media,name,signal,pin,stats):undefined;
  const {size,probeStatus,version}=job?.info??await probeInfo(origin,name,signal);
 if(pin&&(pin.size!==size||pin.version!==version)){await job?.file.close();throw Error('Pinned camera source changed')}
 const expected=pin?.version??job?.info.version;
 const part=job?.part??join(library.root,randomUUID()+'.part');
 const file=job?.file??await open(part,'wx');
 const resumeOffset=job?.offset??0;let bytes=resumeOffset;
  let finish:(()=>number)|undefined,publishing=false;
 try{
    const start=performance.now(),hash=job?.hash??createHash('sha256');
   try{
       const sample=emit&&transferSampler(size,start,resumeOffset);
        const stream=resumeOffset===size?[]:resumeOffset?readRange(origin,name,size,resumeOffset,size-1,expected!,signal):readFull(origin,name,size,expected,signal);
        if(resumeOffset<size)emit?.({phase:'transfer',bytes,total:size,resumeOffset});
        for await(const chunk of stream){
          requireOriginal();
         let pos=0;while(pos<chunk.length){const {bytesWritten}=await file.write(chunk,pos,chunk.length-pos,bytes+pos);if(!bytesWritten)throw Error('short-write');pos+=bytesWritten}
         hash.update(chunk);bytes+=chunk.length;
          if(job){await file.sync();job.checkpoint(bytes);camera?.checkpoint?.(bytes)}
          signal?.throwIfAborted();
         const event=sample?.(bytes,performance.now());if(event)emit!({...event,resumeOffset});
     }
     await file.sync();
    }finally{await file.close()}
    const verify=performance.now(),sha256=hash.digest('hex');
    finish=verification('verification',emit);
    await job?.guard();if(await digest(part)!==sha256)throw Error('copy-mismatch');
       const second=createHash('sha256');for await(const chunk of readFull(origin,name,size,expected,signal,'verification')){requireOriginal();second.update(chunk)}
     if(second.digest('hex')!==sha256)throw Error('source-changed');
      camera?.local();await job?.guard();
      if(job)checkWriterTarget(library.profile,library.root);
       publishing=true;job?.prepare(sha256);
   try{await link(part,path)}catch(e){if(e.code==='EEXIST')throw Error('conflict');throw e}
    if(job)await receiptPublished(library,origin,media,name);
    else{if(await digest(path)!==sha256)throw Error('unclaimed-copy: final digest mismatch');
   try{library.record(media,name,bytes,sha256)}catch(e){throw Error('unclaimed-copy: receipt failed',{cause:e})}
    }return {state:'verified',path,bytes,sha256,probeStatus,resumeOffset,transferMs:verify-start,verificationMs:performance.now()-verify};
  }catch(e){
     if(!publishing)requireOriginal();
    if(job&&['bad-range','source-changed','copy-mismatch'].includes(e.message))throw job.restart(e.message,bytes);
    throw e;
  }finally{finish?.();if(!job)await unlink(part)}
}
