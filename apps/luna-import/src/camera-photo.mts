import {withCatalogSession} from './catalog.mts';
import {jpeg} from './index.mts';
import {probeInfo,readRange} from './source.mts';
import type {Duplex} from 'node:stream';

export const photoLimit=16*1024*1024;

export async function cameraPhoto(origin:string,name:string,signal:AbortSignal,connect:()=>Duplex){
  if(!jpeg(name))throw Error('invalid-selection');
  return withCatalogSession(async (catalog,_,photos)=>{
    if(catalog.state!=='ready')throw Error(catalog.error);
    if(!photos.includes(name))throw Error('photo-not-listed');
    return readRegisteredPhoto(origin,name,signal);
  },connect);
}

export async function readRegisteredPhoto(origin:string,name:string,signal:AbortSignal){
    if(!jpeg(name))throw Error('invalid-selection');
    const {size,version,probeStatus}=await probeInfo(origin,name,signal,'photo');
    if(size>photoLimit)throw Error('photo-too-large');
    if(probeStatus!==206||!/^"[^"\r\n]+"$/.test(JSON.parse(version)[0]))throw Error('versioned range reads unavailable');
    const chunks=[];
    for await(const chunk of readRange(origin,name,size,0,size-1,version,signal,'photo'))chunks.push(chunk);
    const bytes=Buffer.concat(chunks);
    if(bytes.length<4||bytes.readUInt16BE(0)!==0xffd8||bytes[2]!==0xff)throw Error('not-jpeg');
    return bytes;
}
