import {app,BrowserWindow,ipcMain,type IpcMainInvokeEvent} from 'electron'
import {DefaultLunaWirelessPreparation} from './devices/insta360/lunaWirelessPreparation'
import {getSettings,saveSettings} from './storage/fileService'
import {execFile} from 'node:child_process'
import {isIPv4} from 'node:net'
import {networkInterfaces} from 'node:os'
import {appendFileSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {cameraOperation} from './personalOperation'
import {openPersonalOwner} from './personalSave'
import {bindingPatch,consentPatch,startupOwner,wifiConsents} from './personalWifiPrefs'
import {cameraTelemetryInfo} from './devices/insta360/lunaBleCodec'
import type {PersonalWifiBinding as Binding} from '../src/shared/types/settings'

let releaseLeaseForLive:(()=>void)|undefined
let resolveRouteForLive:(()=>Promise<string|undefined>)|undefined
export function stopPersonalFileLeaseForLive():void{releaseLeaseForLive?.()}
export async function resolvePersonalLiveLocalAddress():Promise<string|undefined>{
  return resolveRouteForLive?resolveRouteForLive():undefined
}
export function registerPersonalWifi<T>(catalog:(address:string,verify:()=>Promise<void>,signal:AbortSignal,paths:()=>Promise<unknown>)=>Promise<T>,invalidate:()=>void,isLiveActive?:()=>boolean,onLog?:(event:string,detail?:Record<string,unknown>)=>void) {
  const root=app.getAppPath(), page=pathToFileURL(join(root,'dist/index.html')).href
  type Adapter={adapter:string,label:string,profiles:string[],problem:string|null,connectedProfile:string|null,ssid:string|null}
  const guard=(e:IpcMainInvokeEvent)=>{if(process.platform!=='win32'||process.env.LUNA_PERSONAL_WIFI!=='1'||e.senderFrame!==e.sender.mainFrame||e.senderFrame.url.split('#')[0]!==page)throw Error('Personal launch required.')}
  const helper=(args:string[],signal?:AbortSignal)=>new Promise<string>((resolve,reject)=>{
    signal?.throwIfAborted()
    execFile(join(root,'scripts','PersonalWifi.exe'),args,{windowsHide:true,timeout:30000,signal},(error,out,err)=>{
      if(error)reject(Error(err.trim()||'Camera adapter unavailable.'));else resolve(out.trim())
    })
  })
  const inventory=async():Promise<Adapter[]>=>JSON.parse(await helper(['--inventory']))
  const route=async(mode:string,binding?:Binding,signal?:AbortSignal,extra:string[]=[])=>{
    const address=await helper(binding?[mode,binding.adapter,binding.profile,...extra]:[mode,...extra],signal);signal?.throwIfAborted();if(!isIPv4(address)||address==='0.0.0.0')throw Error('Camera adapter unavailable.');return address
  }
  let saving=false,connections=0
  let preparing:{id:string,sender:Electron.WebContents,owner:DefaultLunaWirelessPreparation}|undefined
  ipcMain.handle('personal:blePrepare',async(e,id:string)=>{
    guard(e);if(typeof id!=='string'||id.length!==36||preparing||saving||connections)throw Error('Camera connection busy.')
    const owner=new DefaultLunaWirelessPreparation('luna-ultra','192.168.42.1',BrowserWindow.fromWebContents(e.sender))
    const attempt={id,sender:e.sender,owner};preparing=attempt
    const stop=()=>{void owner.close().catch(()=>{})};e.sender.once('destroyed',stop)
    try{const result=await owner.prepare({mode:'wireless',deviceId:'luna-ultra',host:'192.168.42.1',connectionAttemptId:id});return result.credentials?.ssid??null}
    finally{e.sender.removeListener('destroyed',stop);try{await owner.close()}finally{if(preparing===attempt)preparing=undefined}}
  })
  ipcMain.handle('personal:bleCancel',async(e,id:string)=>{guard(e);if(preparing?.id===id&&preparing.sender===e.sender)await preparing.owner.close()})
  ipcMain.handle('personal:wifiPreferences',async e=>{
    guard(e);const settings=await getSettings()
    return {binding:settings.personalWifiBinding??null,consents:wifiConsents(settings)}
  })
  ipcMain.handle('personal:wifiInventory',async e=>{
    guard(e);const adapters=await inventory(), settings=await getSettings()
    return {adapters,binding:settings.personalWifiBinding??null,consents:wifiConsents(settings)}
  })
  ipcMain.handle('personal:wifiSetConsent',async(e,expected:Binding,key:unknown,value:unknown)=>{
    guard(e);if(saving||connections||preparing)throw Error('Camera connection busy.')
    saving=true;try{
      return wifiConsents(await saveSettings(consentPatch(await getSettings(),expected,key,value)))
    }finally{saving=false}
  })
  ipcMain.handle('personal:wifiBind',async(e,b:Binding & {requireRoute?:boolean,ssid?:string})=>{
    guard(e);if(saving||connections||preparing)throw Error('Camera connection busy.')
    saving=true;try{
      if(!b||typeof b.adapter!=='string'||typeof b.profile!=='string'||!b.profile.trim())throw Error('Invalid camera profile.')
      if(b.requireRoute===true)await route('--check-camera',b)
      const row=(await inventory()).find(a=>!a.problem&&a.adapter===b.adapter&&a.profiles.includes(b.profile));
      if(!row)throw Error('Adapter or profile unavailable. Refresh Wi-Fi profiles.')
      if(b.requireRoute===true&&(row.connectedProfile!==b.profile||(row.ssid||row.connectedProfile)!==b.ssid))throw Error('Camera network changed. Check again.')
      await saveSettings(bindingPatch(await getSettings(),{adapter:b.adapter,profile:b.profile}))
      if(lease&&(lease.binding?.adapter!==b.adapter||lease.binding?.profile!==b.profile))lose('binding-changed')
    }finally{saving=false}
  })
  const routes=new WeakMap<AbortSignal,{binding?:Binding,address:string}>()
  let owned:ReturnType<typeof openPersonalOwner>|undefined, ownerAddress:string|undefined
  let activeTelemetryTimer:ReturnType<typeof setInterval>|undefined
  const stopTelemetry=()=>{if(activeTelemetryTimer){clearInterval(activeTelemetryTimer);activeTelemetryTimer=undefined}}
  const close=()=>{stopTelemetry();owned?.stop();owned=undefined;invalidate()}
  function lose(reason='unknown'){
    onLog?.('lose',{reason,hadLease:Boolean(lease),leaseLost:Boolean(lease?.lost),hasActive:Boolean(active)})
    close();if(lease&&!lease.lost){lease.lost=true;if(!lease.sender.isDestroyed())lease.sender.send('personal:galleryLost',lease.id)}
    active?.controller.abort()
  }
  const isTransientConnectError=(err:unknown)=>{
    const msg=err instanceof Error?err.message:String(err)
    if(/Camera network changed|Camera adapter changed|Different camera detected|Connection cancelled|status-\d+/i.test(msg))return false
    return /ECONNREFUSED|ECONNRESET|ETIMEDOUT|session-closed|catalog-timeout|Camera did not respond|Camera disconnected/i.test(msg)
  }
  const abortableDelay=(ms:number,signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
    if(signal.aborted){reject(signal.reason??Error('Connection cancelled'));return}
    const timer=setTimeout(()=>{signal.removeEventListener('abort',onAbort);resolve()},ms)
    const onAbort=()=>{clearTimeout(timer);reject(signal.reason??Error('Connection cancelled'))}
    signal.addEventListener('abort',onAbort,{once:true})
  })
  const read=async(address:string,verify:()=>Promise<void>,signal:AbortSignal)=>{
    const backoffs=[600,1200]
    let lastError:unknown
    for(let attempt=0;attempt<=backoffs.length;attempt++){
      await verify();signal.throwIfAborted();if(!active||active.controller.signal!==signal)throw Error('Connection cancelled')
      let established=false
      let stoppedAttempt=false
      let attemptSession:ReturnType<typeof openPersonalOwner>|undefined
      const stopAttempt=()=>{
        if(stoppedAttempt)return
        stoppedAttempt=true
        if(attemptSession&&owned===attemptSession)owned=undefined
        attemptSession?.stop()
      }
      const handleAttemptLost=()=>{
        if(!established){stopAttempt();return}
        if(attemptSession&&owned===attemptSession)lose('owner-lost')
      }
      if(!owned){
        ownerAddress=address
        attemptSession=openPersonalOwner(address,active.sender,handleAttemptLost)
        owned=attemptSession
      }else{
        if(ownerAddress!==address)throw Error('Camera route changed')
        attemptSession=owned
      }
      try{
        const files=await catalog(address,verify,signal,()=>attemptSession!.request(['gallery']))
        if(stoppedAttempt||owned!==attemptSession)throw Error('Camera disconnected')
        established=true
        return files
      }catch(error){
        lastError=error
        stopAttempt()
        if(attempt>=backoffs.length||signal.aborted||!isTransientConnectError(error))throw error
        const delayMs=backoffs[attempt]
        onLog?.('connect-retry',{attempt:attempt+1,delayMs,address,error:error instanceof Error?error.message:String(error)})
        await abortableDelay(delayMs,signal)
      }
    }
    throw lastError
  }
  const connect=cameraOperation(async signal=>{const binding=(await getSettings()).personalWifiBinding;return {binding,address:await route('--saved-camera',binding,signal)}},({address,binding},signal)=>read(address,async()=>{
    if(await route('--check-camera',binding,signal)!==address)throw Error('Camera adapter changed. Retry.')
    routes.set(signal,{binding,address})
  },signal),r=>appendFileSync(join(app.getPath('userData'),'personal-wifi.jsonl'),JSON.stringify(r)+'\n'))
  const startupBinding=startupOwner(getSettings,async binding=>binding)
  async function startup(signal:AbortSignal){
    const binding=await startupBinding();if(!binding)return null
    const settings=await getSettings()
    const allowRadio=settings.personalWifiBinding?.adapter===binding.adapter&&settings.personalWifiBinding?.profile===binding.profile&&wifiConsents(settings).radio===true
    const address=await route('--startup-join',binding,signal,allowRadio?['--allow-radio']:[]);signal.throwIfAborted();routes.set(signal,{binding,address})
    const check=()=>route('--startup-check',binding,signal)
    return read(address,async()=>{if(await check()!==address)throw Error('Camera network changed.')},signal)
  }
  async function readCurrent(binding:Binding,signal:AbortSignal){
    const check=()=>route('--startup-check',binding,signal),address=await check();signal.throwIfAborted();routes.set(signal,{binding,address})
    return read(address,async()=>{if(await check()!==address)throw Error('Camera network changed.')},signal)
  }
  let active:{id:string,sender:Electron.WebContents,channel:string,controller:AbortController,result:Promise<T|null>}|undefined
  let lease:{id:string,sender:Electron.WebContents,binding?:Binding,lost:boolean,files:T,stop:()=>void,signal:AbortSignal}|undefined
  ipcMain.handle('personal:galleryCurrent',async(e,id)=>{
    guard(e);const current=lease,session=owned,address=ownerAddress
    if(!address||!session||!current||current.lost||current.id!==id||current.sender!==e.sender)throw Error('Camera disconnected')
    if(session.busy)return current.files
    const verify=async()=>{try{if(await route('--check-camera',current.binding,current.signal)!==address||current!==lease||owned!==session)throw Error('Camera route changed')}catch(error){if(owned===session)lose('verify-failed');throw error}}
    const fresh=await catalog(address,verify,current.signal,()=>session.request(['gallery']));if(current!==lease||owned!==session)throw Error('Camera disconnected');current.files=fresh;return fresh
  })
  function watch(id:string,sender:Electron.WebContents,binding:Binding|undefined,address:string,files:T){
    const controller=new AbortController()
    stopTelemetry()
    const telemetryTimer=setInterval(()=>{
      if(!lease||lease.stop!==stop||lease.lost||!owned||owned.busy||sender.isDestroyed())return
      void owned.requestTelemetry().then(res=>{
        if(!lease||lease.stop!==stop||lease.lost||sender.isDestroyed())return
        const batteryHex=(res as {battery?:string}|null)?.battery
        if(typeof batteryHex!=='string'||!batteryHex)return
        try{
          const info=cameraTelemetryInfo(Buffer.from(batteryHex,'hex'))
          if(info.camera||info.remote||info.storage)sender.send('personal:telemetry',{...info,observedAt:Date.now()})
        }catch{/* Optional sample. */}
      }).catch(()=>{/* Loss handled by owner/watch timer. */})
    },15_000)
    telemetryTimer.unref()
    activeTelemetryTimer=telemetryTimer
    const stop=()=>{controller.abort();clearInterval(timer);clearInterval(telemetryTimer);if(activeTelemetryTimer===telemetryTimer)activeTelemetryTimer=undefined;sender.removeListener('destroyed',stop);if(lease?.stop===stop){lease=undefined;close()}}
    const timer=setInterval(()=>{
      if(!lease||lease.stop!==stop)return
      try{if(Object.values(networkInterfaces()).some(rows=>rows?.some(row=>row.address===address)))return}catch{return}
      onLog?.('interface-lost',{address,leaseId:id})
      clearInterval(timer);clearInterval(telemetryTimer);if(activeTelemetryTimer===telemetryTimer)activeTelemetryTimer=undefined;if(lease.lost)return;lease.lost=true;close()
      if(!sender.isDestroyed())sender.send('personal:galleryLost',id)
    },1000)
    lease={id,sender,binding,lost:false,stop,files,signal:controller.signal};sender.once('destroyed',stop)
  }
  for(const channel of ['personal:connect','personal:wifiStartup','personal:galleryRetry'])ipcMain.handle(channel,(e,id:string,watchGallery=false)=>{
    guard(e);if(typeof id!=='string'||id.length!==36)throw Error('Invalid connection attempt.')
    if(active?.sender===e.sender&&active.id===id&&active.channel===channel)return active.result
    if(saving||preparing||active){if(channel==='personal:wifiStartup')return null;throw Error('Camera settings busy.')}
    if(isLiveActive?.()){
      if(channel==='personal:wifiStartup')return null
      throw Error('Live camera session is active. Stop Live/Webcam before connecting File Gallery.')
    }
    const retry=channel==='personal:galleryRetry',previous=lease
    if(retry&&(!previous?.lost||previous.id!==id||previous.sender!==e.sender))throw Error('Camera gallery session expired.')
    if(previous&&previous.sender!==e.sender)throw Error('Camera busy')
    if(previous&&!retry)throw Error('Camera already connected')
    const controller=new AbortController(),signal=controller.signal
    const stop=()=>{close();controller.abort()};e.sender.once('destroyed',stop)
    const release=()=>{if(active?.controller===controller){active=undefined;connections--}e.sender.removeListener('destroyed',stop)}
    signal.addEventListener('abort',release,{once:true});connections++
    const operation=retry?(async()=>{
      const binding=(await getSettings()).personalWifiBinding
       if(!binding||binding.adapter!==previous!.binding?.adapter||binding.profile!==previous!.binding?.profile)throw Error('Camera binding changed.')
      return readCurrent(binding,signal)
    })():channel==='personal:wifiStartup'?startup(signal):connect(signal)
    const result=operation.then(files=>{signal.throwIfAborted();const r=routes.get(signal);if((retry||watchGallery===true)&&files!=null&&r){lease=undefined;previous?.stop();watch(id,e.sender,r.binding,r.address,files)}else close();return files}).catch(error=>{onLog?.(retry?'galleryRetry-failed':channel==='personal:wifiStartup'?'startup-failed':'connect-failed',{error:error instanceof Error?error.message:String(error),aborted:signal.aborted});if(active?.controller===controller)close();throw error}).finally(()=>{signal.removeEventListener('abort',release);release()})
    active={id,sender:e.sender,controller,result,channel};return result
  })
  ipcMain.handle('personal:connectCancel',(e,id:string)=>{guard(e);if(lease?.sender===e.sender&&lease.id===id)lease.stop();if(active?.sender===e.sender&&active.id===id){close();active.controller.abort()}})
  releaseLeaseForLive=()=>{if(lease)lease.stop();if(active){close();active.controller.abort()}}
  resolveRouteForLive=async()=>{
    if(ownerAddress)return ownerAddress
    const binding=(await getSettings()).personalWifiBinding
    try{return await route('--check-camera',binding)}catch{}
    if(binding){
      try{return await route('--saved-camera',binding)}catch{}
    }
    return undefined
  }
}
