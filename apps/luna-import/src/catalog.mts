import {createConnection,Socket} from 'node:net';
import {withCameraGrant} from './camera-grant.mts';
import type {Duplex} from 'node:stream';
import {eligible,lrvKey,listedStill} from './index.mts';
import {directory} from './source.mts';
import {deleteFilesRequest,frameChecksum,greeting,listPage,pagePaths,serialRequest,telemetryRequest} from './catalog-wire.mts';
import {optionSerial,requireCameraBinding} from './net10-identity.mts';

type Result={state:'ready',names:string[],serial?:string|null}|{state:'camera-error',error:string};
// Inputs are leaf names from one Camera01 catalog session. Keep the original
// spelling for HTTP and disk. Never resolve a duplicate by listing order.
export function companionMatch(original:string,names:readonly string[],lrvs:readonly string[]){
  if(!eligible(original)||original.length>255||!names.includes(original))throw Error('selection missing from catalog');
  const key=original.slice(4,-4),matches=lrvs.filter(n=>lrvKey(n)===key);
  if(names.filter(n=>n.toLowerCase()===original.toLowerCase()).length!==1||matches.length>1||
    (matches.length===1&&lrvs.filter(n=>n.toLowerCase()===matches[0].toLowerCase()).length!==1))return {state:'ambiguous'} as const;
  return matches.length?{state:'matched',name:matches[0]} as const:{state:'absent'} as const;
}
// Same explicit localAddress binding as Luna AI Cut's insta360TcpProtocol.connectSocket.
export const connectCamera=(localAddress?:string)=>createConnection({host:'192.168.42.1',port:6666,localAddress});
export async function readCatalog(connect:()=>Duplex=connectCamera,timeoutMs=8000):Promise<Result>{
  return withCameraGrant(()=>withCatalogSession(async result=>result,connect,timeoutMs));
}
export function readGalleryCatalog(connect:()=>Duplex=connectCamera,timeoutMs=8000,pipe?:string):Promise<Result>{
  return withCameraGrant(()=>withCatalogSession(async (r,_,photos)=>r.state==='ready'?{state:'ready',names:r.names.concat(photos).sort()}:r,connect,timeoutMs),pipe);
}
// true discovers a serial; a pinned job must verify it before listing on this socket.
export type CatalogIdentity=boolean|{expectedSerial:unknown};
export async function withCatalogSession<T>(use:(result:Result,lrvs:string[],photos:string[])=>Promise<T>,connect:()=>Duplex=connectCamera,timeoutMs=8000,identify:CatalogIdentity=false):Promise<T>{
  const lrvs:string[]=[],photos=new Map<string,string|null>(),stream=connect();
  try{const result=await query(stream,timeoutMs,lrvs,photos,identify);stream.resume();return await use(result,result.state==='ready'?lrvs:[],result.state==='ready'?[...photos.values()].filter((n):n is string=>n!==null):[])}finally{
    const closed=stream instanceof Socket&&!stream.closed?new Promise<void>(done=>stream.once('close',done)):undefined;
    stream.destroy();await closed;
  }
}
// One protocol reader owns framing across sequential queries on this connection.
export function catalogConnection(connect:()=>Duplex,keepAlive=false){
  const stream=connect(),wire={reader:stream[Symbol.asyncIterator](),pending:Buffer.alloc(0),greet:true};
  let timer:NodeJS.Timeout|undefined,sequence=0x91,deleteId=600;
  const stop=()=>{clearInterval(timer);timer=undefined};
  stream.once('close',stop);
  return {
    async read(identify:CatalogIdentity,gallery=false,sampleBattery=gallery){
      const paths:string[]=[];
      const sample:{body?:string}={};
      const lrvs:string[]=[],photos=new Map<string,string|null>();
      const result=await query(stream,8000,lrvs,photos,identify,wire,gallery?paths:undefined,sampleBattery?sample:undefined);
      if(result.state!=='ready')throw Error(result.error);
      // AI Cut 44e672b (MIT), lunaProtocol.startKeepAlive and Insta360TcpSession.refresh:
      // one-way STREAM on this same socket. Keep the existing catalog request numbers intact.
      if(keepAlive&&!timer&&!stream.destroyed)timer=setInterval(()=>{
        if(stream.destroyed||!stream.writable||stream.writableNeedDrain)return;
        const packet=greeting(sequence);sequence=sequence===0xff?0x91:sequence+1;
        stream.write(packet,error=>{if(error)stream.destroy()});
      },1500).unref();
      return {paths,battery:sample.body,names:result.names.concat([...photos.values()].filter((n):n is string=>n!==null)),lrvs,serial:result.serial??null};
    },
    async readTelemetry(timeoutMs=2000):Promise<{battery?:string}>{
      return readOptionTelemetry(stream,wire,timeoutMs);
    },
    async deleteFiles(paths:readonly string[],timeoutMs=20000){
      const id=deleteId;deleteId=deleteId>=699?600:deleteId+1;
      const seq=sequence;sequence=sequence===0xff?0x91:sequence+1;
      await sendDelete(stream,wire,paths,id,seq,timeoutMs);
    },
    async close(){
      stop();
      const closed=stream instanceof Socket&&!stream.closed?new Promise<void>(done=>stream.once('close',done)):undefined;
      stream.destroy();await closed;
    }
  };
}
async function readOptionTelemetry(
  stream:Duplex,
  wire:{reader:AsyncIterator<Buffer>,pending:Buffer,greet:boolean},
  timeoutMs:number,
):Promise<{battery?:string}>{
  let timer:NodeJS.Timeout|undefined;
  const packet=telemetryRequest();
  try{
    timer=setTimeout(()=>stream.destroy(Error('telemetry-timeout')),timeoutMs);
    if(wire.greet){wire.greet=false;stream.write(greeting())}
    await new Promise<void>((resolve,reject)=>stream.write(packet,err=>err?reject(err):resolve()));
    let pending=wire.pending;
    async function ensure(n:number){
      while(pending.length<n){
        const {done,value}=await wire.reader.next();if(done)throw Error('session-closed');
        pending=Buffer.concat([pending,value]);
      }
    }
    while(true){
      await ensure(12);
      if(pending.toString('ascii',0,4)!=='UCD2')throw Error('invalid-frame');
      const type=pending[6],size=pending.readUInt32LE(8);
      if(size>1024*1024||![3,4,5].includes(type))throw Error('unsupported-frame');
      await ensure(size+16);
      const frame=pending.subarray(0,size+16);pending=pending.subarray(size+16);wire.pending=pending;
      if(type!==4)continue;
      if(size<9)throw Error('invalid-frame');
      if(frame.readUInt16LE(15)!==513)continue;
      if(frameChecksum(frame.subarray(0,-4))!==frame.readUInt32LE(frame.length-4))throw Error('invalid-frame');
      if(frame.readUInt16LE(12)!==200||(frame[14]!==2&&frame[14]!==3))return {};
      return {battery:frame.subarray(21,-4).toString('hex')};
    }
  }finally{clearTimeout(timer)}
}
async function sendDelete(stream:Duplex,wire:{reader:AsyncIterator<Buffer>,pending:Buffer,greet:boolean},
  paths:readonly string[],requestId:number,seq:number,timeoutMs:number){
  let timer:NodeJS.Timeout|undefined;
  const packet=deleteFilesRequest(paths,requestId,seq);
  try{
    timer=setTimeout(()=>stream.destroy(Error('delete-timeout')),timeoutMs);
    if(wire.greet){wire.greet=false;stream.write(greeting())}
    await new Promise<void>((resolve,reject)=>stream.write(packet,err=>err?reject(err):resolve()));
    let pending=wire.pending;
    async function ensure(n:number){
      while(pending.length<n){
        const {done,value}=await wire.reader.next();if(done)throw Error('session-closed');
        pending=Buffer.concat([pending,value]);
      }
    }
    while(true){
      await ensure(12);
      if(pending.toString('ascii',0,4)!=='UCD2')throw Error('invalid-frame');
      const type=pending[6],size=pending.readUInt32LE(8);
      if(size>1024*1024||![3,4,5].includes(type))throw Error('unsupported-frame');
      await ensure(size+16);
      const frame=pending.subarray(0,size+16);pending=pending.subarray(size+16);wire.pending=pending;
      if(type!==4)continue;
      if(size<9)throw Error('invalid-frame');
      if(frame.readUInt16LE(15)!==requestId)continue;
      if(frameChecksum(frame.subarray(0,-4))!==frame.readUInt32LE(frame.length-4))throw Error('invalid-frame');
      const status=frame.readUInt16LE(12);
      if(status!==200)throw Error(`delete-status-${status}`);
      return;
    }
  }finally{clearTimeout(timer)}
}
async function query(stream:Duplex,timeoutMs:number,lrvs:string[],photos:Map<string,string|null>,identify:CatalogIdentity,
  wire:{reader:AsyncIterator<Buffer>,pending:Buffer,greet:boolean}={reader:stream[Symbol.asyncIterator](),pending:Buffer.alloc(0),greet:true},galleryPaths?:string[],sample?:{body?:string}):Promise<Result>{
  let s:Duplex|undefined, timer:NodeJS.Timeout|undefined;
  let phase='connecting', pageNumber=0, received=0, frames=0, dynamic=false, serialReplied=false;
  try {
    s=stream;
    function deadline(){clearTimeout(timer); timer=setTimeout(()=>stream.destroy(Error('catalog-timeout')),timeoutMs)}
    const reader=wire.reader;
    let pending:Buffer=wire.pending;
    async function ensure(n:number){
      while(pending.length<n){
        const {done,value}=await reader.next(); if(done) throw Error('session-closed');
        received+=value.length;pending=Buffer.concat([pending,value]);
      }
    }
    async function response(expected:()=>number){
      while(true){
        await ensure(12);
        if(pending.toString('ascii',0,4)!=='UCD2') throw Error('invalid-frame');
        const type=pending[6], size=pending.readUInt32LE(8);
        if(size>1024*1024 || ![3,4,5].includes(type)) throw Error('unsupported-frame');
        await ensure(size+16);
         const frame=pending.subarray(0,size+16); pending=pending.subarray(size+16);wire.pending=pending;frames++;
         if(type!==4) continue;
         if(sample&&size>=9&&size<4096&&frame.readUInt16LE(15)===513&&frame.readUInt16LE(12)===200&&(frame[14]===2||frame[14]===3)&&frameChecksum(frame.subarray(0,-4))===frame.readUInt32LE(frame.length-4)){sample.body=frame.subarray(21,-4).toString('hex');continue}
        if(size<9) throw Error('invalid-frame');
         if(frame.readUInt16LE(15)!==expected()) continue;
         if(expected()===512){
           if(frameChecksum(frame.subarray(0,-4))!==frame.readUInt32LE(frame.length-4))throw Error('invalid-frame');
           serialReplied=true;
         }
        const status=frame.readUInt16LE(12);
        if(status!==200) throw Error(`status-${status}`);
        return frame.subarray(21,-4);
      }
    }
    const names=new Map<string,string>();
    if(wire.greet){
      wire.greet=false;stream.once('connect',()=>{phase='writing-greeting'});
      s.write(greeting(),err=>{if(!err)phase='writing-list'});
    }
     async function readSerial(){deadline();stream.write(serialRequest());return optionSerial(await response(()=>512))}
     // An optional reply can be consumed while waiting for the required catalog/identity reply.
     if(sample)stream.write(telemetryRequest());
    let serial:string|null=null;
    if(typeof identify==='object'){
      serial=await readSerial();
      requireCameraBinding(identify.expectedSerial,serial);
    }
    for(let page=0;page<=100;page++){
      pageNumber=page+1;let id=dynamic?12+page:8+page;
      deadline(); s.write(listPage(page,id,dynamic?0x25+page:0x2c+page),err=>{if(!err)phase=dynamic?'waiting-retry':'waiting-list'});
      if(page===0){clearTimeout(timer);timer=setTimeout(()=>{
        if(phase!=='waiting-list'||!frames){stream.destroy(Error('catalog-timeout'));return}
        dynamic=true;id=12;phase='waiting-retry';deadline();stream.write(listPage(0,id,0x25));
      },timeoutMs)}
      const paths=pagePaths(await response(()=>id));
       for(const path of paths){
         if(/^\/(?:[\w.-]+\/)+[\w.-]+$/.test(path)&&!path.split('/').some(p=>p==='.'||p==='..'))galleryPaths?.push(path);
         if(!path.startsWith(directory)) continue;
         const name=path.slice(directory.length);
        if(listedStill(name)){const key=name.toLowerCase();photos.set(key,photos.has(key)?null:name);continue}
        if(lrvKey(name)){lrvs.push(name);continue}
        if(!eligible(name)) continue;
        if(names.has(name.toLowerCase())) throw Error('ambiguous-catalog');
        names.set(name.toLowerCase(),name);
      }
      if(paths.length<50){
        const result={state:'ready' as const,names:[...names.values()].sort()};
        if(!identify)return result;
        return {...result,serial:identify===true?await readSerial():serial};
      }
    }
    throw Error('page-limit');
  }catch(e){
    const reason=e instanceof Error?e.message:'';
    const code=(e as NodeJS.ErrnoException)?.code;
    if(typeof identify==='object'){
      if(pageNumber>0)return {state:'camera-error',error:'Camera gallery unavailable'};
      if(reason==='Different camera detected')return {state:'camera-error',error:reason};
      const noReply=!serialReplied&&(reason==='catalog-timeout'||reason==='session-closed'||!!code&&['ECONNREFUSED','ECONNRESET','ETIMEDOUT','EHOSTUNREACH','ENETUNREACH'].includes(code));
      return {state:'camera-error',error:noReply?'Camera did not respond':'Camera identity unconfirmed'};
    }
    const error=/^(status-\d{1,5}|catalog-timeout|session-closed|invalid-frame|unsupported-frame|unsupported-page|ambiguous-catalog|page-limit)$/.test(reason)?reason:
      code && ['ECONNREFUSED','ECONNRESET','ETIMEDOUT','EHOSTUNREACH','ENETUNREACH'].includes(code)?code:'session-error';
    return {state:'camera-error',error:error==='catalog-timeout'?`${error}: ${phase}; page=${pageNumber}; received=${received}; frames=${frames}`:error};
  }finally{clearTimeout(timer)}
}
