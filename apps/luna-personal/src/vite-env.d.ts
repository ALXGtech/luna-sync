/// <reference types="vite/client" />

import type { DeviceDebugApi, LunaApi, WifiDebugApi } from './shared/types'

declare global {
  interface PersonalCatalog { files:Awaited<ReturnType<LunaApi['listFiles']>>; telemetry:import('../electron/devices/insta360/lunaBleCodec').CameraTelemetrySample|null }
  interface PersonalFileResult {name:string;state:string;id?:number|string;bytes?:number;total?:number;reason?:string}
  interface PersonalInspection {root:string;version:number;newNames:string[];restoreNames:string[];auto:boolean}
  const __APP_VERSION__: string
  const __DEBUG_STANDALONE__: boolean | undefined

  interface Window {
    personal?: {
      connect?(id:string):Promise<PersonalCatalog>;
      connectCancel(id:string):Promise<void>;
      galleryRetry(id:string):Promise<PersonalCatalog>;
      galleryCurrent(id:string):Promise<PersonalCatalog>;
      viewerPhoto(id:string):Promise<string|{source:string;name:string;size:number|null;streamed:true}>;
      onGalleryLost(listener:(id:string)=>void):()=>void;
      wifiStartup(id:string):Promise<PersonalCatalog|null>;
      inspect():Promise<PersonalInspection>;
      order(kind:'new'|'restore'|'auto',snapshot:Pick<PersonalInspection,'root'|'version'>,names:string[]):Promise<PersonalFileResult|{results:PersonalFileResult[]}>;
      save(id:string):Promise<PersonalFileResult>;
      saveReview(ids:string[]):Promise<{token:string;root:string;rows:{id:string;name:string;state:string}[]}>;
      saveDecision(token:string,ids:string[]):Promise<{results:PersonalFileResult[]}>;
      saveDecision(token:string,ids:null):Promise<void>;
      jobs():Promise<{jobs:(PersonalFileResult & {id:number|string})[]}>;
      catalogSize?(id:string,version:number):Promise<number|null>;
      cachedMediaMeta?(names:string[]):Promise<Record<string,import('./shared/types').CachedMediaMeta>>;
      cancelReview(scope:'row'|'selected'|'all',ids:(number|string)[]):Promise<{token:string;requiresConfirmation:boolean;items:{id:number|string;name:string;state:string;bytes:number|null;eligible:boolean;path?:string;root?:string}[]}>;
      cancelDecision(token:string,choice:'keep'|'apply'|'dismiss'):Promise<void>;
      onProgress(listener:(event:unknown)=>void):void;
    }
    luna: LunaApi
    wifiDebug: WifiDebugApi
    deviceDebug: DeviceDebugApi
  }
}
