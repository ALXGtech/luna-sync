import {createServer} from 'node:http';
import {once} from 'node:events';
import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash} from 'node:crypto';
import {basename,join} from 'node:path';
import {link,mkdir,mkdtemp,rm} from 'node:fs/promises';
import {claimNext,enqueue,finishRun,listJobs,parkTransfer,pauseRestore,reserveWork} from './downloads-queue.mts';
import {bindingForJob,queueProfiles} from './library-binding.mts';
import {inspectNew} from './inspect-new.mts';
import {openLibrary} from './library.mts';
import {ArchiveDestinationLost,importListed,importOne,transferSampler} from './import.mts';
import {cameraInterface,checkOrigin,directory,loopbackIndex,probeInfo} from './source.mts';
import {catalogConnection,connectCamera,withCatalogSession,type CatalogIdentity} from './catalog.mts';
import {acquireCameraGrant,withCameraGrant} from './camera-grant.mts';
import {importLateLrv} from './companion-import.mts';
import {withTarget} from './resume.mts';
import {eligible,jpeg,original} from './index.mts';
import {ArchiveSpaceError,checkArchiveSpace} from './archive-space.mts';
import {checkWriterTarget,withArchiveWriter} from './archive-writer.mts';
import {copyWork,probeWork} from './downloads-worker-work.mts';
import {requireCameraBinding} from './net10-identity.mts';

// Immutable single-object source. No user-controlled origin, redirects or disk reads.
async function serve<T>(name:string,data:Buffer,hash:string,action:(origin:string)=>Promise<T>){
  const server=createServer((req,res)=>{
    if(req.url===directory)return res.end(`<a href="${name}">${name}</a> 01-Jan-2026 00:00 ${data.length}`);
    if(req.url!==directory+name){res.writeHead(404);return res.end()}
    res.setHeader('ETag',`"${hash}"`);
    if(req.headers.range==='bytes=0-0'){
      res.writeHead(206,{'Content-Range':`bytes 0-0/${data.length}`,'Content-Length':1});return res.end(data.subarray(0,1));
    }
    if(req.headers.range){res.writeHead(416);return res.end()}
    res.setHeader('Content-Length',data.length);res.end(data);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    const addr=server.address();if(!addr||typeof addr==='string')throw Error('Loopback unavailable');
    return await action(`http://127.0.0.1:${addr.port}`);
  }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()))}
}
type Fixture={archive:string,media:string,source:string,base64:string};
type Destination=Pick<Fixture,'archive'|'media'>;
async function requireRemoved(profile:string,f:Destination,name:string,bytes:number,hash:string){
  const scan=await inspectNew({state:'ready',names:[name]},f.media,profile,f.archive),row=scan.rows[0];
  if(scan.root!==f.archive||row?.state!=='Previously removed'||row.receipt?.bytes!==bytes||row.receipt.sha256!==hash)throw Error('Restore selection or prior receipt changed');
}
// Use the normal verified importer against a private staging library. The actual
// archive's historical receipt is never deleted, replaced or temporarily hidden.
async function restoreOne(origin:string,profile:string,f:Destination,name:string,bytes:number,hash:string,copy=(lib:ReturnType<typeof openLibrary>)=>importOne(origin,f.media,name,lib)){
  const temp=await mkdtemp(join(profile,'restore-'));
  try{
    const dest=join(temp,'files'),meta=join(temp,'profile');await mkdir(dest);await mkdir(meta);
    const staging=openLibrary(meta,'work',dest);
    try{
      const result=await copy(staging);
      if(result.state!=='verified'||result.bytes!==bytes||result.sha256!==hash||await staging.inspect(f.media,name)!=='verified')throw Error('Restore copy mismatch');
      await requireRemoved(profile,f,name,bytes,hash);
      checkWriterTarget(profile,f.archive);
      const path=join(f.archive,name);await link(join(dest,name),path);return {...result,path};
    }finally{staging.close()}
  }finally{await rm(temp,{recursive:true,force:true})}
}
export async function runNext(profile:string,f:Fixture){
  return withArchiveWriter(profile,()=>runFixtureClaim(profile,f));
}
async function runFixtureClaim(profile:string,f:Fixture){
  const claim=claimNext(profile);if(!claim)return {state:'Idle'};
  const {job,token}=claim,id=Number(job.id),name=String(job.name);
  let enteredImporter=false;
  try{
    if(job.role!=='archive'||f.archive!==job.root||!eligible(name)||job.targetKey!==name.normalize('NFKC').toLowerCase())throw Error('Target mismatch');
    checkWriterTarget(profile,f.archive);
    if(f.media!==job.media||f.source!==job.source||f.source!==directory+name)throw Error('Source identity mismatch');
    if(typeof f.base64!=='string'||!f.base64.length||f.base64.length>4*1024*1024)throw Error('Invalid fixture payload');
    const data=Buffer.from(f.base64,'base64'),hash=createHash('sha256').update(data).digest('hex');
    if(data.toString('base64')!==f.base64||hash!==job.version)throw Error('Source version mismatch');
    const restore=job.intent==='Restore';
    if(restore){
      if(job.priorBytes!==data.length)throw Error('Restore length mismatch');
      await requireRemoved(profile,f,name,data.length,hash);
    }else{
      const scan=await inspectNew({state:'ready',names:[name]},f.media,profile,f.archive);
      if(scan.root!==job.root||!scan.inspectNew.includes(name))throw Error('Target no longer New');
    }
    const lib=openLibrary(profile,'archive',f.archive,true);
    try{
      const result=await serve(name,data,hash,origin=>{enteredImporter=true;return restore?restoreOne(origin,profile,f,name,data.length,hash):importOne(origin,f.media,name,lib)});
      const receipt=lib.receipt(f.media,name);
      if(result.state!=='verified'||result.path!==join(lib.root,name)||receipt?.bytes!==data.length||receipt.sha256!==hash||
        await lib.inspect(f.media,name)!=='verified')throw Error('Pinned receipt mismatch');
      checkWriterTarget(profile,f.archive);finishRun(profile,id,token,{status:'Verified',bytes:data.length,sha256:hash});
      return {id,state:'Verified',path:result.path,...receipt};
    }finally{lib.close()}
  }catch(e){
    finishRun(profile,id,token,{status:enteredImporter?'Indeterminate':'Blocked',reason:e instanceof Error?e.message:String(e)});throw e;
  }
}

type CameraRequest=Destination&{role?:'archive'|'work',bindingId?:string,jobId?:number,retryIdentityTimeout?:boolean,retryVerification?:boolean,work?:string,name?:string,origin:string,localAddress?:string,saveLrv?:boolean,selected?:string[],resume?:{id:number,token:string}};
function cameraIdentity(r:CameraRequest){
  if(r.role!==undefined&&r.role!=='archive'&&r.role!=='work')throw Error('Invalid destination role');
  if(r.role==='work'&&(!r.work||r.saveLrv))throw Error('Explicit working destination required');
  if(!/^[A-Za-z0-9_-]+-internal$/.test(r.media)||!r.archive||checkOrigin(r.origin)!==r.origin)throw Error('Explicit camera internal origin and archive required');
}
type Connector=Parameters<typeof withCatalogSession>[1];
type Batch={busy:boolean,closed:boolean,keepAlive:boolean,address?:string,serial?:string,onLost?:()=>void,onTelemetry?:(batteryHex:string)=>void,lastTelemetryAt?:number,connection?:ReturnType<typeof catalogConnection>,release?:()=>Promise<void>};
const batches=new AsyncLocalStorage<Batch>();
// Only Personal's awaited CLI selection loop enters this scope. Local skips need no grant.
export async function withPersonalCameraBatch<T>(work:()=>Promise<T>,onLost?:()=>void,signal?:AbortSignal,onTelemetry?:(batteryHex:string)=>void){
  // Only the long-lived file owner supplies both loss handling and a lifetime signal.
  const batch:Batch={busy:false,closed:false,onLost,onTelemetry,keepAlive:!!onLost&&!!signal};
  const stop=()=>{batch.closed=true;void batch.connection?.close()};signal?.addEventListener('abort',stop,{once:true});
  try{return await batches.run(batch,work)}finally{
    signal?.removeEventListener('abort',stop);
    batch.closed=true;try{await batch.connection?.close()}finally{await batch.release?.()}
  }
}
async function workerGrant<T>(work:()=>Promise<T>,pipe?:string){
  const batch=batches.getStore();if(!batch)return withCameraGrant(work,pipe);
  if(batch.closed||batch.busy||pipe!==undefined)throw Error('Invalid camera batch ownership');
  batch.busy=true;try{batch.release??=await acquireCameraGrant();return await work()}finally{batch.busy=false}
}
export function personalGalleryPaths(address:string){
  if(!batches.getStore()?.onLost)throw Error('Camera owner required');
  return workerGrant(()=>catalog('http://192.168.42.1',async(_names,_lrvs,_serial,page)=>page,address,undefined,true,true));
}
export function personalReadTelemetry(address:string){
  const batch=batches.getStore();
  if(!batch?.onLost)throw Error('Camera owner required');
  return workerGrant(async()=>{
    const conn=batch.connection;
    if(!batch.release||batch.closed||!conn||batch.address!==address)throw Error('Camera session unavailable');
    try{
      const sample=await conn.readTelemetry(2500);
      if(sample.battery)batch.lastTelemetryAt=Date.now();
      return sample;
    }catch(error){
      if(!conn.isClosed)return {};
      if(batch.onLost&&!batch.closed){batch.closed=true;batch.onLost()}
      await conn.close().catch(()=>{});
      if(batch.connection===conn)batch.connection=undefined;
      throw error;
    }
  });
}
export function personalDeleteCameraPaths(address:string,paths:readonly string[]){
  const batch=batches.getStore();
  if(!batch?.onLost)throw Error('Camera owner required');
  return workerGrant(async()=>{
    if(!batch.release||batch.closed||!batch.connection||!batch.serial||batch.address!==address)throw Error('Camera session unavailable');
    try{await batch.connection.deleteFiles(paths)}
    catch(error){
      if(batch.onLost&&!batch.closed){batch.closed=true;batch.onLost()}
      await batch.connection.close().catch(()=>{});batch.connection=undefined;
      throw error;
    }
  });
}
async function catalog<T>(origin:string,use:(names:string[],lrvs:string[],serial:string|null,page?:{paths:string[],battery?:string,serial:string})=>Promise<T>,localAddress?:string,connect?:Connector,identify:CatalogIdentity=true,gallery=false){
  return cameraInterface.run(localAddress,async()=>{
    const batch=batches.getStore();
    if(batch){
      if(!batch.release||batch.closed||!localAddress||origin!=='http://192.168.42.1'||connect||batch.address&&localAddress!==batch.address)throw Error('Camera batch route changed');
      batch.address=localAddress;
      batch.connection??=catalogConnection(()=>{const socket=connectCamera(localAddress);socket.once('close',()=>{if(!batch.closed&&batch.onLost){batch.closed=true;batch.onLost()}});return socket},batch.keepAlive);
      let page;
      try{
        const wantBattery=gallery||(Boolean(batch.onTelemetry)&&Date.now()-(batch.lastTelemetryAt??0)>=15_000);
        page=await batch.connection.read(identify===true&&batch.serial?{expectedSerial:batch.serial}:identify,gallery,wantBattery);
        if(page.battery&&batch.onTelemetry){
          batch.lastTelemetryAt=Date.now();
          batch.onTelemetry(page.battery);
        }
        if(batch.serial)requireCameraBinding(batch.serial,page.serial);
        if(!page.serial)throw Error('Camera identity unconfirmed');
        batch.serial=page.serial;
       }catch(error){if(batch.onLost&&!batch.closed){batch.closed=true;batch.onLost()}await batch.connection.close();batch.connection=undefined;throw error}
       return use(page.names.filter(original),page.lrvs,page.serial,{paths:page.paths,battery:page.battery,serial:page.serial});
    }
    if(origin==='http://192.168.42.1'||connect)return withCatalogSession(async (result,lrvs,photos)=>{if(result.state!=='ready')throw Error(result.error);return use(result.names.concat(photos.filter(original)),lrvs,result.serial??null)},connect??(()=>connectCamera(localAddress)),8000,identify);
    const {names,serial}=await loopbackIndex(origin,original);
    if(typeof identify==='object')requireCameraBinding(identify.expectedSerial,serial);
    return use(names,[],serial);
  });
}
function strong<T extends {version:string}>(info:T){
  const [tag]=JSON.parse(info.version);
  if(typeof tag!=='string'||!/^"[\x21\x23-\x7e\x80-\xff]*"$/.test(tag))throw Error('Camera source requires a strong ETag');
  return info;
}
async function probePin(origin:string,name:string,localAddress?:string){return strong(await probeInfo(origin,name,undefined,false,localAddress))}
export async function enqueueCamera(profile:string,r:CameraRequest,intent:'New'|'Restore',connect?:Connector){
  cameraIdentity(r);const picks=r.selected;
  if(r.role==='work'&&intent!=='New')throw Error('Working restore unavailable');
  if(!Array.isArray(picks)||!picks.length||new Set(picks).size!==picks.length||!picks.every(n=>typeof n==='string'&&(r.saveLrv?eligible(n):original(n))))throw Error('Explicit unique original selection required');
  return workerGrant(()=>catalog(r.origin,async (names,_,serial)=>{
    const sizes=new Map<string,number>(),selected=[],working=[];
    for(const name of picks){
      if(!names.includes(name))throw Error('Selection no longer listed');
      if(r.role==='work'){working.push({name,...strong(await probeWork(r.origin,name,r.localAddress))});continue}
      const {size,version}=await probePin(r.origin,name,r.localAddress);sizes.set(name,size);selected.push({name,version});
    }
     if(r.role==='work')return reserveWork(profile,r.work!,r.origin,r.media,working,r.localAddress,serial);
     return enqueue(profile,{archive:r.archive,media:r.media,catalog:{state:'ready',names},selected},intent,{origin:r.origin,sizes,saveLrv:r.saveLrv,localAddress:r.localAddress,serial});
  },r.localAddress,connect));
}
type Metrics={bytes?:number,total?:number,mbps?:number,etaSeconds?:number};
// Like AI Cut's createProgressReporter, sample on a clock even when the socket is quiet.
function reportTransfer(total:number,position:()=>number,emit:(metrics:Metrics)=>void){
  let last=position(),showingRate=false;
  const sample=transferSampler(total,performance.now(),last);
  return setInterval(()=>{
    const bytes=position(),event=sample(bytes,performance.now());
    if(!event)return;
    if(bytes>last)emit(event);
    else if(showingRate)emit({bytes,total}); // Withdraw the last ETA once, until bytes advance again.
    showingRate=bytes>last;last=bytes;
  },250);
}
type Controls={signal?:AbortSignal; phase(event:{id:number,token:string,state:string,canPause:boolean}&Metrics):void; pause?: (id:number,token:string)=>void};
export async function runCamera(profile:string,r:CameraRequest,controls?:Controls,connect?:Connector,pipe?:string){
  return workerGrant(()=>withArchiveWriter(profile,async()=>{
    if(r.bindingId===undefined)return runCameraClaim(profile,r,controls,connect);
    const role=r.role,id=r.jobId??r.resume?.id;
    if((role!=='archive'&&role!=='work')||typeof id!=='number'||!Number.isSafeInteger(id)||id<=0||r.resume&&r.resume.id!==id)throw Error('Expected a scoped job identity');
    // IDs are local to a queue. Select a registered namespace before looking up the job.
    const [legacy,...spaces]=queueProfiles(profile);
    const space=r.bindingId==='legacy'?legacy:spaces.find(p=>basename(p)===`library-${role}-${r.bindingId}`);
    if(!space)throw Error('Unknown job binding');
    return withArchiveWriter(space,async()=>{
      const job=listJobs(space).find(j=>j.id===id&&j.role===role);
      if(!job)throw Error('Unknown scoped job');
      const binding=bindingForJob(profile,role,String(job.root));
      if(binding.id!==r.bindingId||binding.profile!==space)throw Error('Job binding mismatch');
      return runCameraClaim(space,{...r,[role]:binding.root,jobId:id},controls,connect);
    });
  }),pipe);
}
async function runCameraClaim(profile:string,r:CameraRequest,controls?:Controls,connect?:Connector){
  cameraIdentity(r);const work=r.role==='work',root=work?r.work!:r.archive;
  const claim=claimNext(profile,{...r,archive:root});if(!claim)return {state:'Idle'};
  const {job,token}=claim,id=Number(job.id),name=String(job.name);let entered=false;
  const ctl=new AbortController(),paused=Error('Transfer paused');let offset=Number(job.checkpoint??0),transfer=false;
  const restore=job.intent==='Restore',archivePhoto=!work&&!restore&&jpeg(name),pausable=!archivePhoto;
  let timer:ReturnType<typeof setInterval>|undefined,verifying=false;
  let workPart=job.workPart==null?undefined:String(job.workPart);
  const phase=(state:string,metrics:Metrics={})=>{
    transfer=state==='Transferring';if(!transfer)clearInterval(timer);
    controls?.phase({id,token,state,canPause:transfer&&pausable,...metrics});
  };
   if(controls)controls.pause=(i,t)=>{if(i===id&&t===token&&transfer&&pausable){phase('Pausing',{bytes:offset,...job.sourceBytes==null?{}:{total:Number(job.sourceBytes)}});ctl.abort(paused)}};
  const onExternalAbort=()=>{if(transfer&&pausable)ctl.abort(paused);else ctl.abort(Error('aborted'))};
  controls?.signal?.addEventListener('abort',onExternalAbort,{once:true});
  if(controls?.signal?.aborted)onExternalAbort();
  try{
    if(job.media!==r.media||job.root!==root||job.role!==(r.role??'archive')||!(job.saveLrv?eligible(name):original(name))||job.source!==directory+name||job.targetKey!==name.normalize('NFKC').toLowerCase()||work&&(restore||job.saveLrv||r.resume&&!workPart))throw Error('Camera job identity mismatch');
    if(!work)checkWriterTarget(profile,r.archive);
    const localAddress=r.localAddress??(job.localAddress==null?undefined:String(job.localAddress));
    let companion:string|undefined;
    const bound=!!r.resume||job.cameraSerial!=null||r.origin==='http://192.168.42.1';
    const receipt=await catalog(r.origin,async (names,lrvs)=>{
      if(!names.includes(name))throw Error(r.resume?'Source missing':'Source no longer listed');
      if(work){
        const pin=strong(await probeWork(r.origin,name,localAddress));if(pin.version!==job.version||pin.size!==job.sourceBytes)throw Error('Pinned camera source changed');
        return withTarget(join(root,name),async()=>{
          const lib=openLibrary(profile,'work',root,true);
          try{
            if(await lib.inspect(r.media,name)!=='new')throw Error('Working target no longer New');
            entered=true;
            return await copyWork(lib,r.origin,r.media,name,pin,offset,workPart??null,ctl.signal,(state,bytes)=>{
              phase(state,{bytes,...pin.size===null?{}:{total:pin.size}});
            },(bytes,state)=>{offset=bytes;workPart=state},localAddress);
          }finally{lib.close()}
        });
      }
      const pin=await probePin(r.origin,name,localAddress);if(pin.version!==job.version||pin.size!==job.sourceBytes)throw Error('Pinned camera source changed');
      return withTarget(join(root,name),async()=>{
        if(restore)await requireRemoved(profile,r,name,pin.size,String(job.priorSha256));
         else {
           const scan=await inspectNew({state:'ready',names},r.media,profile,r.archive,false,{focusNames:new Set([name])}),row=scan.rows.find(j=>j.name===name);
            if(r.resume||r.retryVerification ? row?.state!=='Target reserved'||row.paths.length!==0 : row?.state!=='New')throw Error('Target no longer available for this transfer');
         }
         const lib=openLibrary(profile,'archive',root,true);
         try{
           // The native resumable journal only supports VID_*.mp4. Use the
           // exclusive verified copy for photos; never feed them to its cleanup.
           if(archivePhoto){
             if(r.resume)throw Error('No resumable photo checkpoint');
             await checkArchiveSpace(root,pin.size);
             entered=true;
             return await copyWork(lib,r.origin,r.media,name,pin,0,null,ctl.signal,
               (state,bytes)=>phase(state,{bytes,total:pin.size}),()=>{},localAddress);
           }
             if(r.retryVerification)offset=pin.size;
             if((r.resume||r.retryVerification)&&(lib.hasReceipt(name)||lib.journal(join(lib.root,name).toLowerCase()).load()?.offset!==offset))throw Error('Saved checkpoint changed');
           if(restore)phase('Restoring');
           const copy=(dst:typeof lib)=>importListed(r.origin,r.media,name,dst,names,e=>{
             if(e.phase==='transfer'&&!ctl.signal.aborted){
                if(restore)offset=Number(e.bytes);
               if(!transfer){
                 offset=Number(e.bytes);phase('Transferring',{bytes:offset,total:pin.size});
                  if(controls)timer=reportTransfer(pin.size,()=>offset,metrics=>phase('Transferring',metrics));
               }
             }
             if(e.phase.includes('verification')&&!verifying){ctl.signal.throwIfAborted();verifying=true;phase('Verifying',{bytes:pin.size,total:pin.size})}
           },restore?{signal:ctl.signal,local(){}}:{signal:ctl.signal,checkpoint(n){offset=n},local(){}},pin);
          entered=true;const result=restore?await restoreOne(r.origin,profile,r,name,pin.size,String(job.priorSha256),copy):await copy(lib);
          const rec=lib.receipt(r.media,name);
          if(result.state!=='verified'||!rec||rec.bytes!==pin.size||result.bytes!==pin.size||rec.sha256!==result.sha256||await lib.inspect(r.media,name)!=='verified')throw Error('Camera receipt mismatch');
           if(job.saveLrv===1&&/\.mp4$/i.test(name)){
             try{await importLateLrv(r.origin,r.media,name,lib,ctl.signal,undefined,localAddress,{names,lrvs});companion='verified';}
             catch(e){const reason=e instanceof Error?e.message:String(e);
               if(reason!=='companion-absent'&&reason!=='companion-ambiguous')throw e;
               companion=reason.slice('companion-'.length);
             }
           }
           return rec;
        }finally{lib.close()}
      });
    },localAddress,connect,bound?{expectedSerial:job.cameraSerial}:false);
    if(!work)checkWriterTarget(profile,r.archive);finishRun(profile,id,token,{status:'Verified',bytes:receipt.bytes,sha256:receipt.sha256});return {id,state:'Verified',...receipt,companion};
  }catch(e){
    if(e instanceof ArchiveDestinationLost&&entered&&!work&&!restore&&pausable){
      parkTransfer(profile,id,token,offset,undefined,e.message);throw e;
    }
    if(ctl.signal.aborted&&(e===paused||e?.name==='AbortError'||e?.cause?.cause===paused)){
      if(restore){pauseRestore(profile,id,token);return {id,state:'Paused'}}
      parkTransfer(profile,id,token,offset,workPart);return {id,state:'Transfer paused',checkpoint:offset};
    }
    if(r.resume&&!work&&!verifying&&e instanceof Error&&/^(Restart required:|Pinned camera source changed$)/.test(e.message)){
      parkTransfer(profile,id,token,offset,workPart,'Resume refused: '+e.message);throw e;
    }
    if(r.resume&&!entered){parkTransfer(profile,id,token,offset,workPart);throw e}
    if(r.retryVerification&&!entered){finishRun(profile,id,token,{status:'Indeterminate',reason:String(job.reason)});throw e}
    const msg=e instanceof Error?e.message:String(e);
    const networkInterrupted=!(e instanceof ArchiveSpaceError)&&
      (/^aborted$/i.test(msg)||e?.name==='AbortError'||/ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE|ENOTFOUND|socket hang up|Premature close|fetch failed|session-closed|Camera did not respond|bad-full-response|bad-range|bad-length/i.test(msg));
    if(entered&&!work&&!restore&&pausable&&!verifying&&offset>0&&networkInterrupted){
      parkTransfer(profile,id,token,offset,undefined,msg);throw e;
    }
    finishRun(profile,id,token,{status:entered?'Indeterminate':'Blocked',reason:msg});throw e
  }finally{controls?.signal?.removeEventListener('abort',onExternalAbort);clearInterval(timer);if(controls)delete controls.pause}
}
