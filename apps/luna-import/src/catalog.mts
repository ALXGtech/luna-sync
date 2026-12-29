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
const UCD2_MAGIC=Buffer.from('UCD2','ascii');
const MAX_FRAME_PAYLOAD=8*1024*1024;
type FrameWaiter={onFrame:(frame:Buffer,type:number,size:number)=>void,onChunk?:(bytes:number)=>void,reject:(error:Error)=>void};
// Flowing UCD2 reader modeled on luna-ai-cut insta360TcpProtocol.ts:399-496.
export function catalogConnection(connect:()=>Duplex,keepAlive=false){
  const stream=connect();
  let dead=false,fatalError:Error|undefined,buffer:Buffer=Buffer.alloc(0),greet=true;
  let timer:NodeJS.Timeout|undefined,sequence=0x91,deleteId=600;
  let waiter:FrameWaiter|null=null;
  let activeSample:{body?:string}|undefined;
  let chain:Promise<void>=Promise.resolve();
  const stop=()=>{clearInterval(timer);timer=undefined};
  const detachReadListeners=()=>{
    stream.removeListener('data',onData);
    stream.removeListener('end',onEnd);
  };
  const rejectWaiter=(err:Error)=>{
    const active=waiter;
    waiter=null;
    active?.reject(err);
  };
  const fail=(error:Error)=>{
    if(!dead){dead=true;fatalError=error}
    stop();
    detachReadListeners();
    rejectWaiter(fatalError??error);
  };
  const captureSample=(frame:Buffer,type:number,size:number)=>{
    if(!activeSample||type!==4||size<9||size>=4096)return false;
    if(frame.readUInt16LE(15)!==513||frame.readUInt16LE(12)!==200||(frame[14]!==2&&frame[14]!==3))return false;
    if(frameChecksum(frame.subarray(0,-4))!==frame.readUInt32LE(frame.length-4))return false;
    activeSample.body=frame.subarray(21,-4).toString('hex');
    return true;
  };
  const onData=(chunk:Buffer|Uint8Array)=>{
    if(dead)return;
    const data=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
    if(!data.length)return;
    waiter?.onChunk?.(data.length);
    buffer=buffer.length?Buffer.concat([buffer,data]):data;
    while(!dead&&buffer.length>=4){
      const magic=buffer.indexOf(UCD2_MAGIC);
      if(magic<0){
        // Retain up to 3 trailing bytes so a UCD2 marker split across chunks is never lost.
        buffer=buffer.subarray(Math.max(0,buffer.length-3));
        return;
      }
      if(magic>0)buffer=buffer.subarray(magic);
      if(buffer.length<12)return;
      const type=buffer[6],len=buffer.readUInt32LE(8);
      if(![1,3,4,5].includes(type)||len>MAX_FRAME_PAYLOAD){
        buffer=buffer.subarray(4);
        continue;
      }
      const total=16+len;
      if(buffer.length<total)return;
      const frame=buffer.subarray(0,total);
      buffer=buffer.length===total?Buffer.alloc(0):buffer.subarray(total);
      if(waiter)waiter.onFrame(frame,type,len);
      else captureSample(frame,type,len);
    }
  };
  const onEnd=()=>fail(Error('session-closed'));
  const onError=(error:Error)=>fail(error instanceof Error?error:Error(String(error)));
  const onClose=()=>{
    fail(Error('session-closed'));
    stream.removeListener('error',onError);
  };
  stream.on('data',onData);
  stream.once('end',onEnd);
  stream.on('error',onError);
  stream.once('close',onClose);
  const runExclusive=<T>(fn:()=>Promise<T>):Promise<T>=>{
    const next=chain.then(fn,fn);
    chain=next.then(()=>undefined,()=>undefined);
    return next;
  };
  const readOnce=async(identify:CatalogIdentity,gallery:boolean,sampleBattery:boolean,timeoutMs=8000)=>{
    let opTimer:NodeJS.Timeout|undefined;
    let phase='connecting',pageNumber=0,received=0,frames=0,dynamic=false,serialReplied=false;
    const onConnect=()=>{phase='writing-greeting'};
    const paths:string[]=[],lrvs:string[]=[],photos=new Map<string,string|null>();
    const sample=sampleBattery?{body:undefined as string|undefined}:undefined;
    if(sample)activeSample=sample;
    try{
      if(dead||stream.destroyed)throw fatalError??Error('session-closed');
      const deadline=()=>{
        clearTimeout(opTimer);
        opTimer=setTimeout(()=>{
          const err=Error('catalog-timeout');
          stream.destroy(err);
          rejectWaiter(err);
        },timeoutMs);
      };
      const response=(expected:()=>number)=>new Promise<Buffer>((resolve,reject)=>{
        let settled=false;
        const finish=(err?:Error,body?:Buffer)=>{
          if(settled)return;
          settled=true;
          if(waiter===current)waiter=null;
          if(err)reject(err);else resolve(body!);
        };
        const current:FrameWaiter={
          onChunk(n){received+=n},
          onFrame(frame,type,size){
            frames++;
            if(type!==4)return;
            if(captureSample(frame,type,size))return;
            if(size<9){finish(Error('invalid-frame'));return}
            if(frame.readUInt16LE(15)!==expected())return;
            if(expected()===512){
              if(frameChecksum(frame.subarray(0,-4))!==frame.readUInt32LE(frame.length-4)){finish(Error('invalid-frame'));return}
              serialReplied=true;
            }
            const status=frame.readUInt16LE(12);
            if(status!==200){finish(Error(`status-${status}`));return}
            finish(undefined,frame.subarray(21,-4));
          },
          reject(err){finish(err)},
        };
        waiter=current;
      });
      const names=new Map<string,string>();
      if(greet){
        greet=false;
        stream.once('connect',onConnect);
        stream.write(greeting(),err=>{if(!err)phase='writing-list'});
      }
      if(sample)stream.write(telemetryRequest(),err=>{if(err)rejectWaiter(err)});
      const readSerial=async()=>{
        deadline();
        const reply=response(()=>512);
        stream.write(serialRequest(),err=>{if(err)rejectWaiter(err)});
        return optionSerial(await reply);
      };
      let serial:string|null=null;
      if(typeof identify==='object'){
        serial=await readSerial();
        requireCameraBinding(identify.expectedSerial,serial);
      }
      for(let page=0;page<=100;page++){
        pageNumber=page+1;
        let id=dynamic?12+page:8+page;
        const reply=response(()=>id);
        deadline();
        stream.write(listPage(page,id,dynamic?0x25+page:0x2c+page),err=>{if(!err)phase=dynamic?'waiting-retry':'waiting-list'});
        if(page===0){
          clearTimeout(opTimer);
          opTimer=setTimeout(()=>{
            if(phase!=='waiting-list'||!frames){
              const err=Error('catalog-timeout');
              stream.destroy(err);
              rejectWaiter(err);
              return;
            }
            dynamic=true;id=12;phase='waiting-retry';deadline();
            stream.write(listPage(0,id,0x25),err=>{if(err)rejectWaiter(err)});
          },timeoutMs);
        }
        const pageList=pagePaths(await reply);
        for(const path of pageList){
          if(/^\/(?:[\w.-]+\/)+[\w.-]+$/.test(path)&&!path.split('/').some(p=>p==='.'||p==='..'))gallery&&paths.push(path);
          if(!path.startsWith(directory))continue;
          const name=path.slice(directory.length);
          if(listedStill(name)){const key=name.toLowerCase();photos.set(key,photos.has(key)?null:name);continue}
          if(lrvKey(name)){lrvs.push(name);continue}
          if(!eligible(name))continue;
          if(names.has(name.toLowerCase()))throw Error('ambiguous-catalog');
          names.set(name.toLowerCase(),name);
        }
        if(pageList.length<50){
          const finalSerial=identify===true?await readSerial():identify?serial:null;
          // AI Cut 44e672b (MIT), lunaProtocol.startKeepAlive and Insta360TcpSession.refresh:
          // one-way STREAM on this same socket. Keep the existing catalog request numbers intact.
          if(keepAlive&&!timer&&!dead&&!stream.destroyed)timer=setInterval(()=>{
            if(dead||stream.destroyed||!stream.writable||stream.writableNeedDrain)return;
            const packet=greeting(sequence);sequence=sequence===0xff?0x91:sequence+1;
            stream.write(packet,error=>{if(error)stream.destroy(error)});
          },1500).unref();
          return {paths,battery:sample?.body,names:[...names.values()].sort().concat([...photos.values()].filter((n):n is string=>n!==null)),lrvs,serial:finalSerial};
        }
      }
      throw Error('page-limit');
    }catch(e){
      const reason=e instanceof Error?e.message:'';
      const code=(e as NodeJS.ErrnoException)?.code;
      if(typeof identify==='object'){
        if(pageNumber>0)throw Error('Camera gallery unavailable');
        if(reason==='Different camera detected')throw Error(reason);
        const noReply=!serialReplied&&(reason==='catalog-timeout'||reason==='session-closed'||!!code&&['ECONNREFUSED','ECONNRESET','ETIMEDOUT','EHOSTUNREACH','ENETUNREACH'].includes(code));
        throw Error(noReply?'Camera did not respond':'Camera identity unconfirmed');
      }
      const error=/^(status-\d{1,5}|catalog-timeout|session-closed|invalid-frame|unsupported-frame|unsupported-page|ambiguous-catalog|page-limit)$/.test(reason)?reason:
        code&&['ECONNREFUSED','ECONNRESET','ETIMEDOUT','EHOSTUNREACH','ENETUNREACH'].includes(code)?code:'session-error';
      throw Error(error==='catalog-timeout'?`${error}: ${phase}; page=${pageNumber}; received=${received}; frames=${frames}`:error);
    }finally{
      clearTimeout(opTimer);
      stream.removeListener('connect',onConnect);
      if(activeSample===sample)activeSample=undefined;
    }
  };
  return {
    get isClosed(){return dead||stream.destroyed},
    read(identify:CatalogIdentity,gallery=false,sampleBattery=gallery){
      return runExclusive(()=>readOnce(identify,gallery,sampleBattery));
    },
    readTelemetry(timeoutMs=2000):Promise<{battery?:string}>{
      return runExclusive(async()=>{
        if(dead||stream.destroyed)throw fatalError??Error('session-closed');
        const packet=telemetryRequest();
        return new Promise<{battery?:string}>((resolve,reject)=>{
          let settled=false;
          const finish=(err?:Error,result:{battery?:string}={})=>{
            if(settled)return;
            settled=true;
            clearTimeout(opTimer);
            if(waiter===current)waiter=null;
            if(err)reject(err);else resolve(result);
          };
          const current:FrameWaiter={
            onFrame(frame,type,size){
              if(type!==4)return;
              if(size<9){finish(undefined,{});return}
              if(frame.readUInt16LE(15)!==513)return;
              if(frameChecksum(frame.subarray(0,-4))!==frame.readUInt32LE(frame.length-4)){finish(undefined,{});return}
              if(frame.readUInt16LE(12)!==200||(frame[14]!==2&&frame[14]!==3)){finish(undefined,{});return}
              finish(undefined,{battery:frame.subarray(21,-4).toString('hex')});
            },
            reject(err){finish(err)},
          };
          const opTimer=setTimeout(()=>finish(undefined,{}),timeoutMs);
          waiter=current;
          if(greet){greet=false;stream.write(greeting(),err=>{if(err)finish(err)})}
          if(!settled)stream.write(packet,err=>{if(err)finish(err)});
        });
      });
    },
    deleteFiles(paths:readonly string[],timeoutMs=20000){
      return runExclusive(async()=>{
        if(dead||stream.destroyed)throw fatalError??Error('session-closed');
        const id=deleteId;deleteId=deleteId>=699?600:deleteId+1;
        const seq=sequence;sequence=sequence===0xff?0x91:sequence+1;
        const packet=deleteFilesRequest(paths,id,seq);
        await new Promise<void>((resolve,reject)=>{
          let settled=false;
          const finish=(err?:Error)=>{
            if(settled)return;
            settled=true;
            clearTimeout(opTimer);
            if(waiter===current)waiter=null;
            if(err)reject(err);else resolve();
          };
          const current:FrameWaiter={
            onFrame(frame,type,size){
              if(type!==4)return;
              if(size<9){finish(Error('invalid-frame'));return}
              if(frame.readUInt16LE(15)!==id)return;
              if(frameChecksum(frame.subarray(0,-4))!==frame.readUInt32LE(frame.length-4)){finish(Error('invalid-frame'));return}
              const status=frame.readUInt16LE(12);
              if(status!==200){finish(Error(`delete-status-${status}`));return}
              finish();
            },
            reject(err){finish(err)},
          };
          const opTimer=setTimeout(()=>{
            const err=Error('delete-timeout');
            stream.destroy(err);
            finish(err);
          },timeoutMs);
          waiter=current;
          if(greet){greet=false;stream.write(greeting(),err=>{if(err)finish(err)})}
          if(!settled)stream.write(packet,err=>{if(err)finish(err)});
        });
      });
    },
    async close(){
      fail(Error('session-closed'));
      const closed=stream instanceof Socket&&!stream.closed?new Promise<void>(done=>stream.once('close',done)):undefined;
      if(!stream.destroyed)stream.destroy();
      await closed;
    },
  };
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
