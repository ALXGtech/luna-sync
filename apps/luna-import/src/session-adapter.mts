import {join} from 'node:path';
import type {Duplex} from 'node:stream';
import {withCatalogSession} from './catalog.mts';
import {parkTransfer,type claimNext} from './downloads-queue.mts';
import {importListed} from './import.mts';
import type {openLibrary} from './library.mts';
import {withTarget} from './resume.mts';
import {sessionPolicy, type Effect} from './session-policy.mts';

type Identity = {camera:string; medium:string};
type Options = {
  now():number; boundCamera:string; origin:string; openCatalog():Duplex;
  identify(peer:Duplex, signal:AbortSignal):Promise<Identity>;
  webcam:{start(lease:number, signal:AbortSignal):Promise<void>;
    stop(lease:number):Promise<boolean|void>; recover(lease:number, signal:AbortSignal):Promise<Identity>};
  error(reason:unknown):void;
};
type Job = {library:ReturnType<typeof openLibrary>; medium:string; name:string;
  checkpoint?(offset:number):void; persistPause?():Promise<void>; local?():void};
type Result = Awaited<ReturnType<typeof importListed>>;

export function sessionAdapter(options:Options) {
  if (!options.boundCamera || !/^http:\/\/127\.0\.0\.1:\d+$/.test(options.origin)) throw Error('offline adapter requires bound camera and loopback origin');
  const paused = () => Error('session paused');
  const switchFailed = (cause:unknown) => Error('Could not switch camera mode',{cause});
  let retryPause:{lease:number; save():Promise<void>} | undefined;
  let tail = Promise.resolve();
  let active:AbortController | undefined;
  let pending:{job:Job; done:PromiseWithResolvers<Result>} | undefined;
  const policy = sessionPolicy(options.now, dispatch);
  function enqueue(work:()=>Promise<void>) { tail = tail.then(work).catch(options.error); }
  function cancelPending(reason=paused()) {pending?.done.reject(reason); pending=undefined;}
  function identity(id:Identity) {
    if (id.camera!==options.boundCamera || !id.medium) throw Error('camera identity mismatch');
    return id;
  }
  async function catalog<T>(signal:AbortSignal,use:(names:string[],id:Identity,peer:Duplex)=>Promise<T>) {
    signal.throwIfAborted();
    const peer=options.openCatalog(); const abort=()=>{peer.destroy()};
    signal.addEventListener('abort',abort,{once:true});
    try {return await withCatalogSession(async r=>{
      signal.throwIfAborted(); if(r.state!=='ready') throw Error(r.error);
      const id=identity(await options.identify(peer,signal)); signal.throwIfAborted();
      return use(r.names,id,peer);
    },()=>peer)} finally {signal.removeEventListener('abort',abort)}
  }
  function dispatch(e:Effect) {
    if(e.kind==='close' || e.kind==='drain') {
      active?.abort(paused());
      if(e.kind==='drain' && e.owner==='webcam') enqueue(()=>stop(e.lease));
      return;
    }
    const ctl=new AbortController(), {signal}=ctl; active=ctl;
    if(e.kind==='connect') {
      const lease=policy.state.lease;
      enqueue(async()=>{
        try {
          signal.throwIfAborted();
          if(e.owner==='webcam') identity(await options.webcam.recover(lease!,signal));
          else await catalog(signal,async()=>{});
          signal.throwIfAborted(); policy.result(e.attempt,'verified');
        } catch(err) {
          if(signal.aborted)return;
          const reason=err instanceof Error?err.message:'';
          const transient=/^(catalog-timeout|session-closed|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH)\b/.test(reason);
          policy.result(e.attempt,transient?'absent':'blocked'); options.error(err);
        }
      }); return;
    }
    if(e.kind!=='grant')return;
    if(e.owner==='webcam') {
      enqueue(async()=>{
        try {
          await catalog(signal,async()=>{}); signal.throwIfAborted();
          await options.webcam.start(e.lease,signal);
        } catch(err) {if(!signal.aborted){ policy.stopWebcam(e.lease); options.error(switchFailed(err)); }}
      }); return;
    }
    const {job,done}=pending!; pending=undefined;
    enqueue(async()=>{
      const freed=Promise.withResolvers<void>();
      let local=false;
      const release=()=>{if(active===ctl)active=undefined; policy.release(e.lease); freed.resolve()};
      const transfer=()=>withTarget(join(job.library.root,job.name),()=>catalog(signal,async(names,id,peer)=>{
        if(id.medium!==job.medium) throw Error(`Cannot resume ${job.name}: medium identity mismatch`);
        if(!names.includes(job.name)) throw Error('Source missing');
        return importListed(options.origin,id.medium,job.name,job.library,names,undefined,{
          signal,checkpoint:job.checkpoint,local(){local=true; peer.destroy(); release(); job.local?.()}
        });
      }));
      const work=job.library.role==='archive'?withArchiveWriter(job.library.profile,transfer):transfer();
      void work.then(result=>{release(); done.resolve(result)},async err=>{
        // IncomingMessage can wrap the request's AbortError in ECONNRESET.
        const canceled=!local && signal.aborted && (err===signal.reason || err?.name==='AbortError' || err?.cause?.cause===signal.reason);
        if(canceled && job.persistPause){
          // Transfer cleanup has closed the file and committed the resume journal.
          // A persistent queue must acknowledge its own pause before the next grant.
           try {await job.persistPause()} catch(failure){
             retryPause={lease:e.lease,save:async()=>{await job.persistPause!();release()}}; freed.resolve();
             const reason=switchFailed(failure);done.reject(reason);options.error(reason);return;
           }
        }
        if(!local && signal.aborted && !canceled) policy.disconnect(); // Failed checkpoint/close: abandon handoff.
        release();
        if(local && ['ENOENT','ENOTDIR','EACCES','EPERM'].includes(err?.code))done.reject(Error('Waiting for folder',{cause:err}));
        else if(local && err?.message==='conflict')done.reject(Error('Verification failed',{cause:err}));
        else if(!local && err?.message?.startsWith('Restart required:'))done.reject(Error(`Cannot resume ${job.name}: ${err.message}`,{cause:err}));
        else done.reject(canceled?signal.reason:err);
      });
      await freed.promise;
    });
  }
  async function stop(lease:number) {
    if(policy.state.lease!==lease || !policy.state.draining)return;
    try {
      if(await options.webcam.stop(lease)===false) throw Error('producer release not confirmed');
      policy.release(lease);
    }
    catch(err){const reason=switchFailed(err);policy.stopWebcam(lease); cancelPending(reason); options.error(reason)}
  }
  function request(owner:'transfer'|'webcam', displayed?:number) {
    return displayed===undefined ? policy.acquire(owner)!==undefined : policy.switchOwner(displayed,owner);
  }
  return {
    get state(){return policy.state}, connect:policy.connect, tick:policy.tick, networkAvailable:policy.networkAvailable,
    disconnect(){cancelPending(); policy.disconnect()},
    lost(attempt:number){if(policy.state.attempt===attempt && policy.state.link==='online'){
      cancelPending(); active?.abort(paused()); policy.lost(attempt);
    }},
    webcam:(displayed?:number)=>request('webcam',displayed),
    retryPause(lease:number){
      const retry=retryPause;
      if(!retry || retry.lease!==lease || policy.state.lease!==lease)return false;
      retryPause=undefined;
      enqueue(async()=>{try{await retry.save()}catch(err){retryPause=retry;options.error(switchFailed(err))}});
      return true;
    },
    stopWebcam(lease:number){if(policy.state.lease===lease && policy.state.owner==='webcam'){
      cancelPending(); if(policy.state.draining) enqueue(()=>stop(lease));
      policy.stopWebcam(lease);
    }},
    download(job:Job & {claim?:NonNullable<ReturnType<typeof claimNext>>},displayed?:number){
      if(pending || job.library.role!=='archive')return;
      const transfer={...job};
      if(job.claim){
        const {job:row,token}=job.claim;
        if(row.name!==job.name || row.media!==job.medium || row.root!==job.library.root ||
          row.cameraOrigin!==options.origin || row.role!=='archive' || row.intent!=='New')throw Error('Transfer claim mismatch');
        const profile=job.library.profile,id=Number(row.id),notify=job.checkpoint;
        let offset=Number(row.checkpoint??0);
        transfer.checkpoint=n=>{offset=n;notify?.(n)};
        transfer.persistPause=async()=>{parkTransfer(profile,id,token,offset)};
      }
      const done=Promise.withResolvers<Result>(); pending={job:transfer,done};
      if(request('transfer',displayed))return done.promise;
      pending=undefined;
    },
    async idle(){let last; do {last=tail; await last} while(last!==tail)}
  };
}
import {withArchiveWriter} from './archive-writer.mts';
