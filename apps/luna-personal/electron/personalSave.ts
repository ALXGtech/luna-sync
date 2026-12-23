import {app,ipcMain,type IpcMainInvokeEvent,type WebContents} from 'electron'
import {isAbsolute,join} from 'node:path'
import {getSettings,saveSettings} from './storage/settingsService'
import {personalCacheBudget,setOrphanCleanupHook} from './storage/cacheBudgetService'
import {execFile,spawn,type ChildProcess} from 'node:child_process'
import {get as httpGet} from 'node:http'
import {pathToFileURL} from 'node:url'
import {randomUUID} from 'node:crypto'
import {beginFramePreview,openCameraPreviewUrl} from './media/personalFramePreview'
import {cameraTelemetryInfo} from './devices/insta360/lunaBleCodec'
const origins=new Map<string,string>()
let revision=0
export function indexOriginals(files:{id:string,name:string,sourceUrl?:string}[]) {
  ++revision;origins.clear();for(const f of files)if(f.sourceUrl===`http://192.168.42.1/storage_internal/DCIM/Camera01/${f.name}` && /^(?:VID_[\w-]+\.mp4|[\w-]+\.jpe?g)$/i.test(f.name))origins.set(f.id,f.name)
}
type JobId=number|string
type CancelItem={id:JobId,name:string,state:string,bytes:number|null,eligible:boolean,reason?:string,path?:string,root?:string}
type CancelReview={items:CancelItem[],requiresConfirmation:boolean}
const validId=(id:unknown)=>typeof id==='number'?Number.isSafeInteger(id)&&id>0:typeof id==='string'&&/^[1-9]\d*:[1-9]\d*$/.test(id)&&id.split(':').every(n=>Number.isSafeInteger(Number(n)))
let live:{id:JobId,token:string,proc:ChildProcess}|undefined
let busy=false
export function hasActivePersonalTransfer():boolean{return Boolean(live)||busy}
export function stopPersonalOwnerForLive():void{if(owner&&!owner.busy)owner.stop()}
function watchWorker(proc:ChildProcess){
  proc.on('message',msg=>{
    if(!msg||typeof msg!=='object'||!('type' in msg)||msg.type!=='capability'||!('id' in msg)||!('token' in msg))return;
    if(typeof msg.token==='string'&&(typeof msg.id==='number'||typeof msg.id==='string'))live={proc,id:msg.id,token:msg.token};
    else if(live?.proc===proc)live=undefined;
  });
  proc.once('close',()=>{if(live?.proc===proc)live=undefined});
}
function pauseTransfer(id:JobId){
  if(!live||live.id!==id)throw Error('Transfer no longer pausable');
  const {proc,token}=live;live=undefined;
  return new Promise((resolve,reject)=>{
    const done=(ok:boolean)=>{proc.off('message',message);proc.off('close',closed);ok?resolve({id,state:'Transfer paused'}):reject(Error('Transfer no longer pausable'))};
    const closed=()=>done(false);
    const message=(msg:unknown)=>{if(msg&&typeof msg==='object'&&'type' in msg&&msg.type==='pause-result'&&'token' in msg&&msg.token===token)done('ok' in msg&&msg.ok===true)};
    proc.on('message',message);proc.once('close',closed);
    proc.send({type:'pause',id,token},err=>{if(err)closed()});
  });
}
type Owner={sender:WebContents,proc:ChildProcess,readonly busy:boolean,request:(args:string[])=>Promise<unknown>,requestTelemetry:()=>Promise<unknown>,stop:()=>void}
let owner:Owner|undefined
export function openPersonalOwner(address:string,sender:WebContents,lost:()=>void){
  if(owner)throw Error('Camera busy');
  const proc=spawn(process.env.LUNA_PERSONAL_NODE||'node',[join(app.getAppPath(),'scripts/personal-import.mjs'),'file-owner',address],{windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});watchWorker(proc);
  let pending:{reportProgress:boolean,isTelemetry:boolean,resolve:(value:unknown)=>void,reject:(e:Error)=>void}|undefined;
  let telemetryDone:Promise<void>|null=null;
  let waitingUser=false;
  const stop=()=>{if(owner!==session)return;owner=undefined;waitingUser=false;telemetryDone=null;sender.removeListener('destroyed',stop);pending?.reject(Error('Camera disconnected'));pending=undefined;if(proc.connected)proc.send({type:'stop'},()=>{})};
  const failed=()=>{if(owner===session){stop();lost()}};
  const dispatch=(args:string[],isTelemetry:boolean)=>new Promise<unknown>((resolve,reject)=>{
    pending={reportProgress:!isTelemetry&&!['save-review','camera-review','camera-delete-apply','camera-delete-check'].includes(args[0]),isTelemetry,resolve,reject};
    proc.send({type:'operation',args},err=>{if(err)failed()});
  });
  const session:Owner={
    proc,
    sender,
    stop,
    get busy(){return Boolean((pending&&!pending.isTelemetry)||waitingUser)},
    async request(args){
      if(owner!==session)throw Error('Camera busy or disconnected');
      if(pending?.isTelemetry&&telemetryDone&&!waitingUser){
        waitingUser=true;
        try{await telemetryDone}finally{waitingUser=false}
      }
      if(owner!==session||pending||waitingUser)throw Error('Camera busy or disconnected');
      return dispatch(args,false);
    },
    requestTelemetry(){
      if(owner!==session||pending||waitingUser)return Promise.resolve(null);
      const p=dispatch(['telemetry'],true);
      const settled=p.then(()=>undefined,()=>undefined);
      telemetryDone=settled;
      void settled.then(()=>{if(telemetryDone===settled)telemetryDone=null});
      return p;
    },
  };
  owner=session;sender.once('destroyed',stop);proc.once('error',failed);proc.once('exit',failed);proc.once('disconnect',failed);
  proc.on('message',(msg:any)=>{if(owner!==session)return;
    if(msg?.type==='lost'){failed();return}
    if(msg?.type==='telemetry'&&typeof msg.battery==='string'&&!sender.isDestroyed()){
      try{
        const info=cameraTelemetryInfo(Buffer.from(msg.battery,'hex'));
        if(info.camera||info.remote||info.storage)sender.send('personal:telemetry',{...info,observedAt:Date.now()});
      }catch{/* Optional sample. */}
      return;
    }
    if(msg?.type==='camera-delete-progress'&&!sender.isDestroyed()){
      sender.send('personal:cameraDeleteProgress',{phase:msg.phase,done:msg.done,total:msg.total,name:msg.name});
      return;
    }
    if(msg?.type==='progress'&&pending?.reportProgress&&!sender.isDestroyed())sender.send('personal:progress',msg.value);
    if(msg?.type==='done'&&pending){const op=pending;pending=undefined;if(msg.error)op.reject(Error(msg.error));else op.resolve(msg.result)}
  });return session;
}
function invoke(args:string[],sender?:WebContents){if(sender&&owner){if(sender!==owner.sender)throw Error('Camera busy');return owner.request(args)}return new Promise<unknown>((resolve,reject)=>{
  const proc=spawn(process.env.LUNA_PERSONAL_NODE||'node',['--disable-warning=ExperimentalWarning',join(app.getAppPath(),'scripts/personal-import.mjs'),...args],{windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});if(sender)watchWorker(proc);let last:unknown,err='';
  let pending='';proc.stdout!.setEncoding('utf8');proc.stdout!.on('data',chunk=>{pending+=chunk;let end;while((end=pending.indexOf('\n'))>=0){const line=pending.slice(0,end);pending=pending.slice(end+1);try{const event=JSON.parse(line);last=event;if(sender&&args[0]!=='save-review'&&!sender.isDestroyed())sender.send('personal:progress',event)}catch{err='Unexpected importer response'}}});
  proc.stderr!.on('data',s=>{err=(err+s).slice(-2000)});proc.on('error',reject);proc.on('close',code=>code===0?resolve(last):reject(Error(err.trim()||'Import stopped')))
})}
export async function attachFavoriteProofs(root:string,files:{name:string,deleteIdentity?:string,favoriteFileStamp?:string,favoriteSource?:unknown}[]){
  for(const f of files)if(f.deleteIdentity)f.favoriteFileStamp=f.deleteIdentity;
  const profile=join(app.getPath('userData'),'importer');
  const {access}=await import('node:fs/promises');
  try{await access(profile)}catch{return}
  for(const role of ['archive','work'])try{
    const rows=await invoke(['favorite-index',profile,role,root]) as {name:string,id:string,proof:unknown}[];
    const byName=new Map(rows.map(row=>[row.name,row]));
    for(const f of files){const row=byName.get(f.name);if(row&&f.favoriteFileStamp===row.id)f.favoriteSource=row.proof}
    return;
  }catch{/* No matching destination binding. */}
}
async function probeCameraVersion(address:string,href:string,signal?:AbortSignal){
  if(!href.startsWith('/storage_internal/DCIM/Camera01/'))return null;
  return new Promise<{size:number,version:string}|null>(resolve=>{
    const req=httpGet('http://192.168.42.1'+href,{agent:false,localAddress:address,signal,headers:{'Accept-Encoding':'identity',Range:'bytes=0-0'}},res=>{
      const status=res.statusCode,length=Number(res.headers['content-length']);
      const size=status===200?length:Number(/^bytes 0-0\/(\d+)$/.exec(res.headers['content-range']??'')?.[1]);
      const version=JSON.stringify([res.headers.etag??null,res.headers['last-modified']??null]);
      res.destroy();
      resolve((status===200||status===206&&length===1)&&Number.isSafeInteger(size)&&size>0?{size,version}:null);
    });
    req.on('error',()=>resolve(null));
    req.setTimeout(5000,()=>{req.destroy();resolve(null)});
  });
}
export async function attachCameraFavoriteProofs(address:string,serial:string,files:{name:string,href?:string,favoriteSource?:unknown}[],signal?:AbortSignal){
  const cleanSerial=serial.trim();
  if(!cleanSerial||!address)return;
  const root=(await getSettings()).personalGalleryFolder;
  if(!root||!isAbsolute(root))return;
  const profile=join(app.getPath('userData'),'importer');
  const {access}=await import('node:fs/promises');
  try{await access(profile)}catch{return}
  type ProofRow={name:string,id:string,bytes?:number,proof:{serial:string,media:string,source:string,version:string,sha256:string}};
  let rows:ProofRow[]=[];
  for(const role of ['archive','work'])try{
    rows=await invoke(['favorite-index',profile,role,root]) as ProofRow[];
    break;
  }catch{/* No matching destination binding. */}
  if(!rows.length)return;
  const bySource=new Map<string,ProofRow|null>();
  for(const row of rows){
    if(row.proof?.serial!==cleanSerial||!row.proof.source||!Number.isSafeInteger(row.bytes)||!(row.bytes!>0))continue;
    bySource.set(row.proof.source,bySource.has(row.proof.source)?null:row);
  }
  const matches=files.flatMap(file=>{
    const row=file.href?bySource.get(file.href):null;
    return row?[{file,row}]:[];
  });
  for(let i=0;i<matches.length;i+=4){
    if(signal?.aborted)return;
    await Promise.all(matches.slice(i,i+4).map(async({file,row})=>{
      const info=await probeCameraVersion(address,row.proof.source,signal);
      if(info&&info.size===row.bytes&&info.version===row.proof.version)file.favoriteSource=row.proof;
    }));
  }
}
export async function runOrphanRestoreCleanup(): Promise<{ removedDirs: number; reclaimedBytes: number; skippedSlots: number }> {
  const profile=join(app.getPath('userData'),'importer')
  try {
    return await invoke(['cleanup-orphans',profile]) as { removedDirs: number; reclaimedBytes: number; skippedSlots: number }
  } catch {
    return { removedDirs: 0, reclaimedBytes: 0, skippedSlots: 0 }
  }
}
export function registerPersonalSave(){
  setOrphanCleanupHook(runOrphanRestoreCleanup)
  const profile=join(app.getPath('userData'),'importer');
  busy=false;
  const trusted=(url:string)=>url.split('#')[0]===pathToFileURL(join(app.getAppPath(),'dist/index.html')).href;
  function checkSaveSender(e:IpcMainInvokeEvent){
    if(e.sender.isDestroyed()||e.senderFrame!==e.sender.mainFrame||!trusted(e.senderFrame?.url||''))throw Error('Unexpected window');
  }
  async function saveRoot(){
    const root=(await getSettings()).personalGalleryFolder;
    if(!root||!isAbsolute(root))throw Error('Check the PC/NAS folder in Settings');
    return root;
  }
  type SaveRow={id:string,name:string,state:string,resumable?:boolean,restorable?:boolean,inRecycleBin?:boolean};
  type SaveSnapshot={token:string,expires:number,root:string,version:number,session:Owner|undefined,pin:string,rows:SaveRow[]};
  const batchReviews=new WeakMap<WebContents,SaveSnapshot>();
  function currentCamera(sender:WebContents){
    if(owner?owner.sender!==sender:process.env.LUNA_PERSONAL_WIFI==='1')throw Error('Camera catalog unavailable');
    return owner;
  }
  function checkBatchCamera(e:IpcMainInvokeEvent,version:number,session:Owner|undefined){
    checkSaveSender(e);
    if(version!==revision||session!==currentCamera(e.sender))throw Error('Camera selection changed. Review again.');
  }
  ipcMain.handle('personal:saveReview',async(e,ids:unknown)=>{
    checkSaveSender(e);
    if(busy)throw Error('Another save is active');
    batchReviews.delete(e.sender);
    if(!Array.isArray(ids)||ids.length<2||new Set(ids).size!==ids.length)throw Error('Select current camera originals');
    const names=ids.map(id=>{const name=typeof id==='string'&&origins.get(id);if(!name)throw Error('Select current camera originals');return name});
    if(new Set(names.map(name=>name.toLowerCase())).size!==names.length)throw Error('Select distinct camera originals');
    const version=revision,session=currentCamera(e.sender);busy=true;
    try{
      const root=await saveRoot();checkBatchCamera(e,version,session);
      const review=await invoke(['save-review',profile,'archive',root,'--current-camera',...names],e.sender) as {pin:string,rows:{name:string,state:string,resumable?:boolean,restorable?:boolean,inRecycleBin?:boolean}[]};
      if(root!==await saveRoot())throw Error('PC/NAS folder changed. Review again.');
      checkBatchCamera(e,version,session);
      if(typeof review?.pin!=='string'||!/^[a-f0-9]{64}$/.test(review.pin)||!Array.isArray(review.rows)||review.rows.length!==names.length||
          review.rows.some((row,i)=>row?.name!==names[i]||typeof row.state!=='string'))throw Error('Invalid Save review');
      const token=randomUUID(),rows=review.rows.map(({name,state,resumable,restorable,inRecycleBin},i)=>({id:ids[i] as string,name,state,...(resumable?{resumable:true}:{}),...(restorable?{restorable:true}:{}),...(inRecycleBin?{inRecycleBin:true}:{})}));
      const entry={token,expires:Date.now()+60000,root,version,session,pin:review.pin,rows};
      batchReviews.set(e.sender,entry);
      setTimeout(()=>{if(batchReviews.get(e.sender)===entry)batchReviews.delete(e.sender)},60000).unref();
      return {token,root,rows};
    }finally{busy=false}
  });
  ipcMain.handle('personal:saveDecision',async(e,token:unknown,ids:unknown)=>{
    checkSaveSender(e);
    const entry=batchReviews.get(e.sender);
    if(!entry||typeof token!=='string'||entry.token!==token)throw Error('Review again.');
    batchReviews.delete(e.sender);
    if(ids===null)return;
    if(Date.now()>=entry.expires)throw Error('Review expired. Review again.');
    const allowed=new Map(entry.rows.filter(row=>row.state==='Eligible'||row.resumable===true||row.restorable===true).map(row=>[row.id,row]));
    if(!Array.isArray(ids)||!ids.length||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'||!allowed.has(id)))throw Error('Invalid reviewed selection');
    if(busy)throw Error('Another save is active');busy=true;
    try{
      if(entry.root!==await saveRoot())throw Error('PC/NAS folder changed. Review again.');
      checkBatchCamera(e,entry.version,entry.session);
      const chosenRows=ids.map(id=>allowed.get(id)!);
      const chosen=chosenRows.map(row=>row.name);
      const hasResumable=chosenRows.some(row=>row.resumable===true);
      const saveLrv=(await getSettings()).personalSaveLrv===true;
      await personalCacheBudget.enforceBudget().catch(()=>{});
      const result=await invoke(['save-confirm',profile,'archive',entry.root,'--current-camera',...(saveLrv?['--save-lrv']:[]),...(hasResumable?['--resume-paused']:[]),entry.pin,JSON.stringify(chosen),...entry.rows.map(row=>row.name)],e.sender) as {stale?:boolean,name?:string,state?:string,results?:{name:string,state:string}[]};
      if(result?.stale)throw Error('Camera or archive changed. Review again.');
      const completed=new Map((result?.results??[result]).map(row=>[row.name,row]));
      if(completed.size!==chosen.length||chosen.some(name=>!completed.get(name)?.state))throw Error('Save outcome unavailable. Check Downloads.');
      return {results:entry.rows.flatMap(({name,state,resumable,restorable})=>state!=='Eligible'&&!resumable&&!restorable?[{name,state}]:completed.has(name)?[completed.get(name)!]:(resumable||restorable)?[{name,state}]:[])};
    }finally{busy=false}
  });
  // AI Cut 44e672b, MIT, GlobalDownloadProgress.handleCancel guards repeat clicks.
  // Personal also pins the complete backend review, including excluded rows.
  const reviews=new WeakMap<WebContents,{token:string,expires:number,review:CancelReview,all:boolean}>();
  const restarts=new WeakMap<WebContents,{token:string,expires:number,review:CancelReview}>();
  ipcMain.handle('personal:restartReview',async(e,id)=>{
    if(e.senderFrame!==e.sender.mainFrame||!trusted(e.senderFrame?.url||'')||!validId(id)||busy)throw Error('Review again.');
    const review=await invoke(['restart-review',profile,JSON.stringify([id])]) as CancelReview;
    const token=randomUUID();restarts.set(e.sender,{token,expires:Date.now()+60000,review});
    const {name,bytes}=review.items[0];return {token,name,bytes};
  });
  ipcMain.handle('personal:restartDecision',async(e,token,confirm)=>{
    const entry=restarts.get(e.sender);
    if(e.senderFrame!==e.sender.mainFrame||!trusted(e.senderFrame?.url||'')||!entry||entry.token!==token)throw Error('Review again.');
    restarts.delete(e.sender);if(confirm!==true)return;
    if(busy||entry.expires<Date.now())throw Error('Review again.');busy=true;
    try{return await invoke(['restart-apply',profile,JSON.stringify(entry.review)],e.sender)}finally{busy=false}
  });
  type PartialRow={name?:string,path?:string,bytes?:number,root:string,state:string,pin?:string,token?:string,suggested:boolean};
  const partials=new WeakMap<WebContents,{id:string,expires:number,rows:PartialRow[]}>();
  ipcMain.handle('personal:partialReview',async e=>{
    if(e.senderFrame!==e.sender.mainFrame||!trusted(e.senderFrame?.url||''))throw Error('Unexpected window');
    const entry={id:randomUUID(),expires:Date.now()+60000,rows:[] as PartialRow[]};partials.set(e.sender,entry);
    entry.rows=await invoke(['partial-review',profile]) as PartialRow[];
    return {id:entry.id,rows:entry.rows.map(({pin,token,...row})=>({...row,eligible:!!token}))};
  });
  ipcMain.handle('personal:partialDecision',async(e,id,index,action)=>{
    if(e.senderFrame!==e.sender.mainFrame||!trusted(e.senderFrame?.url||''))throw Error('Unexpected window');
    const entry=partials.get(e.sender);if(!entry||entry.id!==id)throw Error('Review again.');
    partials.delete(e.sender);
    const row=Number.isSafeInteger(index)?entry.rows[index]:undefined;
    if(!row?.token||Date.now()>=entry.expires||!['recover','discard','cleanup'].includes(action)||action==='cleanup'&&!row.suggested)throw Error('Review again.');
    if(busy)throw Error('Another save is active');busy=true;
    try{return await invoke(['partial-apply',profile,action,JSON.stringify(row)])}finally{busy=false}
  });
  async function checkAll(ids:JobId[]){
    const {jobs}=await invoke(['queue-list',profile]) as {jobs:{id:JobId}[]};
    const selected=new Set(ids);
    if(jobs.length!==selected.size||jobs.some(j=>!selected.has(j.id)))throw Error('Queue changed. Review again.');
  }
  ipcMain.handle('personal:cancelReview',async(e,scope,ids)=>{
    if(e.senderFrame!==e.sender.mainFrame||!trusted(e.senderFrame?.url||''))throw Error('Unexpected window');
    reviews.delete(e.sender);
    if(!['row','selected','all'].includes(scope)||!Array.isArray(ids)||!ids.length||!ids.every(validId)||new Set(ids).size!==ids.length||scope==='row'&&ids.length!==1)throw Error('Invalid queue selection');
    if(scope==='all')await checkAll(ids);
    const review=await invoke(['queue-cancel-review',profile,JSON.stringify(ids)]) as CancelReview;
    const remaining=new Set(ids);
    if(typeof review?.requiresConfirmation!=='boolean'||!Array.isArray(review.items)||review.items.some(i=>!i||!remaining.delete(i.id)||typeof i.name!=='string'||typeof i.state!=='string'||(i.bytes===null?i.eligible:!Number.isSafeInteger(i.bytes)||i.bytes<0)||typeof i.eligible!=='boolean'||i.eligible&&['Verifying','Verified'].includes(i.state))||remaining.size)throw Error('Queue changed. Review again.');
    const token=randomUUID(),entry={token,expires:Date.now()+60000,review,all:scope==='all'};reviews.set(e.sender,entry);
    setTimeout(()=>{if(reviews.get(e.sender)===entry)reviews.delete(e.sender)},60000).unref();
    const items=review.items.map(({id,name,state,bytes,eligible,reason,path,root})=>({id,name,state,bytes,eligible,reason,path,root}));
    return {token,items,requiresConfirmation:scope!=='row'||review.requiresConfirmation||!items[0].eligible||items[0].bytes!==0};
  });
  ipcMain.handle('personal:cancelDecision',async(e,token,choice)=>{
    if(e.senderFrame!==e.sender.mainFrame||!trusted(e.senderFrame?.url||''))throw Error('Unexpected window');
    const entry=reviews.get(e.sender);
    if(!entry||entry.token!==token)throw Error('Review again.');
    reviews.delete(e.sender);
    if(choice==='dismiss')return;
    if(Date.now()>=entry.expires)throw Error('Review expired. Review again.');
    if(entry.all)await checkAll(entry.review.items.map(i=>i.id));
    if(choice==='keep'){
      const queued=entry.review.items.filter(i=>i.eligible&&i.state==='Queued').map(i=>i.id);
      if(queued.length)await invoke(['queue-action',profile,'pause',JSON.stringify(queued)]);
      return;
    }
    if(choice!=='apply'||!entry.review.items.some(i=>i.eligible))throw Error('No eligible downloads');
    await invoke(['queue-cancel-apply',profile,JSON.stringify(entry.review)]);
  });
  ipcMain.handle('personal:viewerPhoto',async(e,id)=>{
    const session=owner,name=origins.get(id);
    if(e.senderFrame!==e.sender.mainFrame||!trusted(e.senderFrame?.url||'')||!session||session.sender!==e.sender||!name||!/\.jpe?g$/i.test(name))throw Error('Camera photo unavailable');
    const data=await session.request(['viewer-photo',name]) as string|{streamed:true,size?:number,name?:string};
    if(owner!==session||origins.get(id)!==name)throw Error('Camera preview changed');
    if(typeof data==='string')return data;
    if(data&&typeof data==='object'&&data.streamed===true&&data.name===name){
      const lease=beginFramePreview(e.sender);
      const opened=openCameraPreviewUrl(e.sender,`http://192.168.42.1/storage_internal/DCIM/Camera01/${name}`,name,lease,'image');
      return {source:opened.source,name,size:Number.isSafeInteger(data.size)?data.size:null,streamed:true as const};
    }
    throw Error('Camera preview changed');
  });
  async function inspect(sender:WebContents){
    const version=revision, catalog=new Set(origins.values()),session=owner;
    if(process.env.LUNA_PERSONAL_WIFI==='1'){
      if(!session||session.sender!==sender)throw Error('Camera catalog unavailable');
      const page=await session.request(['gallery']) as {complete?:boolean,paths?:string[]};
      if(owner!==session||page?.complete!==true||!Array.isArray(page.paths)||!page.paths.every(p=>typeof p==='string'))throw Error('Camera catalog unavailable');
      const present=new Set(page.paths);for(const name of catalog)if(!present.has('/storage_internal/DCIM/Camera01/'+name))catalog.delete(name);
    }else if(!catalog.size)throw Error('Camera catalog unavailable');
    const root=(await getSettings()).personalGalleryFolder;
    if(!root||!isAbsolute(root))throw Error('Check the PC/NAS folder in Settings');
    const result=await invoke(['inspect',profile,'archive',root,...catalog]) as {state:string,newNames:string[],restoreNames:string[],recycleBinNames?:string[]}|null;
    if(result?.state!=='Ready'||!Array.isArray(result.newNames)||!Array.isArray(result.restoreNames))throw Error('History unavailable');
    const names=[...result.newNames,...result.restoreNames];
    if(names.some(name=>!catalog.has(name))||new Set(names).size!==names.length)throw Error('Invalid history response');
    const restoreSet=new Set(result.restoreNames);
    const recycleBinNames=Array.isArray(result.recycleBinNames)?result.recycleBinNames.filter(name=>typeof name==='string'&&restoreSet.has(name)):[];
    const settings=await getSettings();
    if(version!==revision||session!==owner||settings.personalGalleryFolder!==root)throw Error('Camera or folder changed');
    return {root,version,newNames:result.newNames,restoreNames:result.restoreNames,recycleBinNames,auto:settings.personalAutoNew===true};
  }
  ipcMain.handle('personal:locateReview',async(e,candidate:unknown)=>{
    checkSaveSender(e);
    if(typeof candidate!=='string'||!isAbsolute(candidate))throw Error('Choose a folder to review.');
    const root=await saveRoot();
    return invoke(['locate-review',profile,'archive',root,candidate]);
  });
  ipcMain.handle('personal:locateApply',async(e,candidate:unknown,token:unknown)=>{
    checkSaveSender(e);
    if(typeof candidate!=='string'||!isAbsolute(candidate)||typeof token!=='string'||!/^[0-9a-f]{64}$/.test(token))throw Error('Review again');
    const root=await saveRoot();
    const result=await invoke(['locate-apply',profile,'archive',root,candidate,token]) as {candidate?:string,message?:string};
    if(!result||typeof result.candidate!=='string'||!isAbsolute(result.candidate))throw Error('Relocation failed.');
    await saveSettings({personalGalleryFolder:result.candidate});
    return result;
  });
  ipcMain.handle('personal:inspect',e=>{if(!trusted(e.senderFrame?.url||''))throw Error('Unexpected window');return inspect(e.sender)});
  type CameraDeleteSnapshot={token:string,expires:number,root:string,version:number,session:Owner,serial:string,marks:unknown[],selection:unknown,priorState:unknown};
  const cameraDeleteReviews=new WeakMap<WebContents,CameraDeleteSnapshot>();
  ipcMain.handle('personal:cameraReview',async(e,request)=>{
    if(e.senderFrame!==e.sender.mainFrame||!trusted(e.senderFrame?.url||''))throw Error('Unexpected window');
    cameraDeleteReviews.delete(e.sender);
    const {marks,selection}=request??{};
    const isPath=(v:unknown)=>typeof v==='string'&&v.length<=1024&&v.startsWith('/')&&!v.includes('\\')&&v.slice(1).split('/').every(p=>p&&p!=='.'&&p!=='..');
    if(!Array.isArray(marks)||marks.length>20000||marks.some(m=>!m||!isPath(m.path)||typeof m.favorite!=='boolean')||
      !['selected','except-favorites','synced'].includes(selection?.mode)||
      ![selection.visible,selection.selected,selection.unchecked].every(p=>Array.isArray(p)&&p.length<=20000&&p.every(isPath)))throw Error('Invalid camera review');
    const session=owner,version=revision,root=(await getSettings()).personalGalleryFolder;
    if(session?.sender===e.sender&&!session.busy){
      try{
        const live=await session.request(['camera-review',profile,root??'',String(version),JSON.stringify({marks,selection})]) as {
          report:{dryRun:boolean,queueChecked:boolean,root?:string,rows:unknown[],eligible:number,requestedEligible:number},
          state:unknown,serial:string
        };
        if(version!==revision||session!==owner||(await getSettings()).personalGalleryFolder!==root)throw Error('Camera or PC/NAS folder changed. Review again.');
        if(live?.report&&live.report.dryRun===false&&live.report.requestedEligible>0&&typeof live.serial==='string'){
          const token=randomUUID(),entry:CameraDeleteSnapshot={token,expires:Date.now()+60000,root:root??'',version,session,serial:live.serial,marks,selection,priorState:live.state};
          cameraDeleteReviews.set(e.sender,entry);
          setTimeout(()=>{if(cameraDeleteReviews.get(e.sender)===entry)cameraDeleteReviews.delete(e.sender)},60000).unref();
          return {...live.report,token};
        }
        return live.report;
      }catch(err){
        if(err instanceof Error&&/Review again/.test(err.message))throw err;
        /* Incomplete snapshot falls back to read-only dry-run below. */
      }
    }
    const report=await new Promise<unknown>((resolve,reject)=>{
      const child=execFile(process.env.LUNA_PERSONAL_NODE||'node',[join(app.getAppPath(),'scripts/personal-camera-review.mjs'),'--stdin'],
        {windowsHide:true,timeout:30000,maxBuffer:24*1024*1024},(error,stdout)=>{
          if(error)return reject(Error('Camera review unavailable'));
          try{resolve(JSON.parse(stdout))}catch{reject(Error('Camera review unavailable'))}
        });
      child.stdin?.on('error',()=>{});
      child.stdin?.end(JSON.stringify({profile,root,serial:undefined,revision:version,inventory:undefined,marks,selection}));
    });
    if(version!==revision||session!==owner||(await getSettings()).personalGalleryFolder!==root)throw Error('Camera or PC/NAS folder changed. Review again.');
    return report;
  });
  ipcMain.handle('personal:cameraDeleteDecision',async(e,token:unknown,confirm:unknown)=>{
    checkSaveSender(e);
    const entry=cameraDeleteReviews.get(e.sender);
    cameraDeleteReviews.delete(e.sender);
    if(confirm!==true)return {state:'Cancelled'};
    if(!entry||typeof token!=='string'||entry.token!==token||Date.now()>=entry.expires)throw Error('Selection or copy status changed. Review again.');
    if(busy)throw Error('Another camera operation is active');
    const root=(await getSettings()).personalGalleryFolder??'';
    if(entry.root!==root||entry.version!==revision||entry.session!==owner||owner.sender!==e.sender)throw Error('Camera or PC/NAS folder changed. Review again.');
    busy=true;
    try{
      const result=await entry.session.request(['camera-delete-apply',profile,entry.root,String(entry.version+1),JSON.stringify({
        marks:entry.marks,selection:entry.selection,priorState:entry.priorState,
      })]) as {state:string,report?:{dryRun:boolean,requestedEligible:number,[k:string]:unknown},stateSnapshot?:unknown,[k:string]:unknown};
      if(result?.state==='Review again'&&result.report){
        let nextToken:string|undefined;
        if(result.report.dryRun===false&&result.report.requestedEligible>0&&result.stateSnapshot&&entry.session===owner){
          nextToken=randomUUID();
          const refreshed:CameraDeleteSnapshot={...entry,token:nextToken,expires:Date.now()+60000,priorState:result.stateSnapshot};
          cameraDeleteReviews.set(e.sender,refreshed);
          setTimeout(()=>{if(cameraDeleteReviews.get(e.sender)===refreshed)cameraDeleteReviews.delete(e.sender)},60000).unref();
        }
        return {state:'Review again',report:{...result.report,...(nextToken?{token:nextToken}:{})}};
      }
      return result;
    }finally{busy=false}
  });
  ipcMain.handle('personal:cameraDeleteCheck',async(e,journalId?:unknown)=>{
    checkSaveSender(e);
    const {access}=await import('node:fs/promises');
    try{await access(join(profile,'camera-delete-journal.json'))}catch{return {found:false}}
    const id=typeof journalId==='string'&&journalId.trim()?journalId.trim():'';
    const root=(await getSettings()).personalGalleryFolder??'';
    if(owner?.sender===e.sender&&!owner.busy){
      return owner.request(['camera-delete-check',profile,root,id]);
    }
    return invoke(['camera-delete-check-offline',profile,...(id?[id]:[])]);
  });
  ipcMain.handle('personal:cameraDeleteDismiss',async(e,journalId:unknown)=>{
    checkSaveSender(e);
    if(typeof journalId!=='string'||!journalId.trim())throw Error('Invalid journal');
    return invoke(['camera-delete-dismiss',profile,journalId.trim()]);
  });
  ipcMain.handle('personal:order',async(e,kind,snapshot,selection)=>{
    if(!trusted(e.senderFrame?.url||''))throw Error('Unexpected window');
    if(!['new','restore','auto'].includes(kind)||!Array.isArray(selection)||!selection.length)throw Error('Invalid selection');
    if(busy)throw Error('Another save is active');busy=true;
    try {
      const current=await inspect(e.sender);
      if(current.version!==revision||current.version!==snapshot?.version||current.root!==snapshot?.root)throw Error('Camera or folder changed');
      if(kind==='auto'&&!current.auto)throw Error('Automatic download disabled');
      const allowed=new Set(kind==='restore'?current.restoreNames:current.newNames);
      if(selection.some(name=>!allowed.has(name)))throw Error('Selection changed. Reopen the list.');
      const saveLrv=(await getSettings()).personalSaveLrv===true;
      await personalCacheBudget.enforceBudget().catch(()=>{});
      return await invoke([kind==='restore'?'restore':'new',profile,'archive',current.root,...(saveLrv?['--save-lrv']:[]),...new Set<string>(selection)],e.sender);
    } finally {busy=false}
  });
  ipcMain.handle('personal:jobs',async e=>{
    if(!trusted(e.senderFrame?.url||''))throw Error('Unexpected window');
    const snapshot=await invoke(['queue-list',profile]) as {jobs:{id:JobId,state:string,actions:string[]}[]};
    for(const row of snapshot.jobs){
      if(live?.id===row.id&&row.state==='Claimed')row.actions=['pause-transfer'];
    }
    return snapshot;
  });
  ipcMain.handle('personal:queueClearFinished',async e=>{
    if(!trusted(e.senderFrame?.url||''))throw Error('Unexpected window');
    return invoke(['queue-clear-finished',profile]);
  });
  ipcMain.handle('personal:queueAction',async(e,action,ids)=>{
    if(!trusted(e.senderFrame?.url||''))throw Error('Unexpected window');
    if(!['pause','resume','run','pause-transfer','resume-transfer','recheck-space','retry'].includes(action)||!Array.isArray(ids)||!ids.length||new Set(ids).size!==ids.length||!ids.every(validId))throw Error('Invalid queue selection');
    if(action==='pause'||action==='resume')return invoke(['queue-action',profile,action,JSON.stringify(ids)]);
    if(ids.length!==1)throw Error('Select one transfer');
    if(action==='recheck-space')return invoke(['queue-action',profile,action,JSON.stringify(ids)]);
    if(action==='pause-transfer')return pauseTransfer(ids[0]);
    if(busy)throw Error('Another save is active');busy=true;
    try{
      if(action==='run'||action==='resume-transfer'||action==='retry')await personalCacheBudget.enforceBudget().catch(()=>{});
      return await invoke(['queue-action',profile,action,JSON.stringify(ids)],e.sender)
    }finally{busy=false}
  });
  ipcMain.handle('personal:save',async(e,selection:unknown)=>{
    checkSaveSender(e);
    const ids=[...new Set(Array.isArray(selection)?selection:[selection])];
    if(!ids.length)throw Error('Select a current camera original');
    if(ids.length!==1)throw Error('Review the batch before saving.');
    const names=ids.map(id=>{const name=typeof id==='string'&&origins.get(id);if(!name)throw Error('Select a current camera original');return name});
    if(busy)throw Error('Another save is active');busy=true;
    try {
      const root=await saveRoot();
      if(ids.some((id,i)=>origins.get(id)!==names[i]))throw Error('Camera selection changed');
      const saveLrv=(await getSettings()).personalSaveLrv===true;
      await personalCacheBudget.enforceBudget().catch(()=>{});
      return await invoke(['save',profile,'archive',root,...(saveLrv?['--save-lrv']:[]),...new Set(names)],e.sender);
    } finally {busy=false}
  })
}
