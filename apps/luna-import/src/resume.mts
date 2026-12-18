import {createHash} from 'node:crypto';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {lstat,mkdir,open} from 'node:fs/promises';
import {join} from 'node:path';
import {checkedDir,type openLibrary} from './library.mts';
import {directory,probeInfo,readRange} from './source.mts';
import {checkArchiveSpace,type VolumeStats} from './archive-space.mts';
import {checkWriterTarget} from './archive-writer.mts';
import {newPartial} from './partial-guard.mts';

type Library=ReturnType<typeof openLibrary>;
const key=(value:string)=>createHash('sha256').update(value).digest('hex');
// Windows releases the pipe instance even on TerminateProcess. Lock the final
// name, not the source: two media can collide on the same destination.
export async function withTarget<T>(target:string,action:()=>Promise<T>){
 const lock=createServer(s=>s.destroy());lock.listen('\\\\.\\pipe\\luna-import-'+key(target.toLowerCase()));
 try{await once(lock,'listening')}catch(e){throw Error('archive target busy',{cause:e})}
 try{return await action()}finally{await new Promise<void>(resolve=>lock.close(()=>resolve()))}
}

export async function archivePart(library:Library,origin:string,media:string,name:string,signal?:AbortSignal,pin?:{size:number,version:string},stats?:VolumeStats){
 checkWriterTarget(library.profile,library.root);
 const target=join(library.root,name).toLowerCase();const journal=library.journal(target);
 const id=publicationId(library,origin,media,name);
 const dir=join(library.root,'.luna-import'),part=join(dir,id+'.part');
  const old=journal.load(),offset:number=old?.offset??0;
  if(old?.pending)throw Error('Cleanup pending: review temporary files');
 const restart=(why:string,retained=offset)=>Error(`Restart required: ${why} (${retained} bytes retained)`);
 if(old&&old.id!==id)throw restart('different source or medium');
  const info=await probeInfo(origin,name,signal).catch(e=>{if(old&&e.message==='bad-range')throw restart(e.message);throw e});
 const {size,version}=info;
 if(pin&&(pin.size!==size||pin.version!==version))throw Error('Pinned camera source changed');
  // Only a suffix transfer requires Range support. A complete checkpoint
  // still goes through the pinned full source read and digest comparison.
  if(offset&&offset<size&&info.probeStatus!==206)throw restart('probe Range ignored');
 if(old&&(old.size!==size||old.version!==version||!Number.isSafeInteger(offset)||offset<0||offset>size))throw restart('source identity or size changed');
  checkedDir(library.root);
   await checkArchiveSpace(library.root,size-offset,stats);
   checkWriterTarget(library.profile,library.root);
  if(!old)await mkdir(dir,{recursive:true});checkedDir(dir);
 const stamp=(s:{dev:bigint,ino:bigint})=>`${s.dev}:${s.ino}`;
 async function guard(identity:string,links:number){
   checkedDir(dir);const st=await lstat(part,{bigint:true});
   if(!st.isFile()||st.nlink!==BigInt(links)||stamp(st)!==identity)throw restart('partial ownership mismatch');
 }
 if(old)await guard(old.file,1);
  let file:Awaited<ReturnType<typeof open>>|undefined;
  try{
    const hash=createHash('sha256');
    const parent=stamp(await lstat(dir,{bigint:true}));
    const state=(identity:string,bytes:number)=>({id,size,version,file:identity,offset:bytes,sha256:hash.copy().digest('hex'),parent,origin,media,name});
    let expectedFile=old?.file;
    if(!old){
      let created:Awaited<ReturnType<typeof newPartial>>|undefined,rollback=false;
      try{await journal.initialize(async()=>{
        created=await newPartial(library.root,id,name,library.profile);
        if(created.parent!==parent)throw restart('partial directory changed');
        expectedFile=created.file;return state(expectedFile,0);
      })}catch(e){
        if(created){checkWriterTarget(library.profile,library.root);rollback=journal.load()===undefined}
        throw e;
      }finally{await created?.finish(rollback)}
    }
    file=await open(part,'r+');
    const st=await file.stat({bigint:true}),identity=stamp(st);await guard(identity,1);
    if(identity!==expectedFile)throw restart('partial ownership mismatch');
    const checkpoint=(bytes:number)=>journal.save(state(identity,bytes));
   if(old){
     if(identity!==old.file||st.size<BigInt(offset)||st.size>BigInt(size))throw restart('local size or ownership changed');
     if(offset)for await(const chunk of file.createReadStream({start:0,end:offset-1,autoClose:false}))hash.update(chunk);
     if(hash.copy().digest('hex')!==old.sha256)throw restart('local prefix mismatch');
      if(offset&&offset<size&&!/^"[^"\r\n]*"$/.test(JSON.parse(version)[0])){
       const remote=createHash('sha256');
        try{for await(const chunk of readRange(origin,name,size,0,offset-1,version,signal))remote.update(chunk)}catch(e){if(['bad-range','source-changed'].includes(e.message))throw restart(e.message);throw e}
       if(remote.digest('hex')!==old.sha256)throw restart('remote prefix mismatch');
     }
    }
    return {part,file,offset,hash,checkpoint,info,restart,guard:()=>guard(identity,1),
      prepare(sha256:string){journal.save({id,size,version,file:identity,offset:size,sha256,parent,origin,media,name,publication:1})}};
  }catch(e){await file?.close();throw e}
}
export function publicationId(lib:Library,origin:string,media:string,name:string){return key(JSON.stringify([lib.role,lib.root.toLowerCase(),origin,media,directory+name]))}
