import {get,type IncomingMessage} from 'node:http';
import {isIPv4} from 'node:net';
import {AsyncLocalStorage} from 'node:async_hooks';
// Nested archive probes, prefix checks and verification reads inherit the
// interface selected for this worker's control connection.
export const cameraInterface=new AsyncLocalStorage<string|undefined>();
import {parseIndex,original,eligible,lrvKey,jpeg} from './index.mts';
export const directory='/storage_internal/DCIM/Camera01/';
export function checkOrigin(origin:string){
 if(origin!=='http://192.168.42.1' && !/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(origin))throw Error('unsupported-origin');
 return new URL(origin).origin;
}
type PreviewMode=boolean|'photo';
function request(origin:string,name?:string,range?:string,tag?:string,signal?:AbortSignal,preview:PreviewMode=false,localAddress?:string){
 if(name!==undefined && !(preview==='photo'?jpeg(name):preview?eligible(name)||lrvKey(name):original(name)))throw Error('invalid-name');
 const pinned=cameraInterface.getStore();
 if(pinned!==undefined&&localAddress!==undefined&&pinned!==localAddress)throw Error('interface-mismatch');
 const address=pinned??localAddress;
 if(address!==undefined&&(!isIPv4(address)||address==='0.0.0.0'))throw Error('invalid-interface');
 if(address===undefined&&origin==='http://192.168.42.1')throw Error('missing-interface');
 return new Promise<IncomingMessage>((resolve,reject)=>{
   const req=get(checkOrigin(origin)+directory+(name??''),{agent:false,signal,localAddress:address,headers:{'Accept-Encoding':'identity',...(range?{Range:range}:{}),...(tag?{'If-Range':tag}:{})}},resolve);
   req.on('error',reject);req.setTimeout(10000,()=>req.destroy(Error('timeout')));
 });
}
function identity(r:IncomingMessage){return !r.headers['content-encoding']||r.headers['content-encoding']==='identity'}
export async function list(origin:string){
  if(checkOrigin(origin)==='http://192.168.42.1'){
    const {readCatalog}=await import('./catalog.mts');
    const result=await readCatalog();if(result.state!=='ready')throw Error(result.error);
    return result.names;
  }
 return (await loopbackIndex(origin)).names;
}
// HTTP-only fixture transport. The physical camera always uses UCD2.
export async function loopbackIndex(origin:string,accept=eligible){
 if(!checkOrigin(origin).startsWith('http://127.0.0.1:'))throw Error('loopback required');
 const r=await request(origin);try{
   if(r.statusCode!==200||!identity(r))throw Error('unsupported-index');
   const chunks:Buffer[]=[];let n=0;
   for await(const chunk of r){n+=chunk.length;if(n>1048576)throw Error('index-too-large');chunks.push(chunk)}
    const id=r.headers['x-fixture-camera-serial'];
     return {names:parseIndex(Buffer.concat(chunks).toString('utf8'),accept),serial:typeof id==='string'&&/^[A-Z0-9]{8,64}$/.test(id)?id:null};
 }finally{r.destroy()}
}
export async function probeInfo(origin:string,name:string,signal?:AbortSignal,preview:PreviewMode=false,localAddress?:string){
     const r=await request(origin,name,'bytes=0-0',undefined,signal,preview,localAddress);try{
    const status=r.statusCode, length=Number(r.headers['content-length']);
     if(status===401||status===403)throw Error(`media-access-denied-${status}`);
     if(status===404)throw Error('Media not found on camera (HTTP 404)');
   const size=status===200?length:Number(/^bytes 0-0\/(\d+)$/.exec(r.headers['content-range']??'')?.[1]);
   if(!identity(r)||!Number.isSafeInteger(size)||size<=0||!(status===200||status===206&&length===1))throw Error('bad-range');
   if(status===206){let n=0;for await(const chunk of r)n+=chunk.length;if(n!==1)throw Error('bad-range')}
    return {size,probeStatus:status,version:version(r)};
 }finally{r.destroy()}
}
export async function probe(origin:string,name:string){return (await probeInfo(origin,name)).size}
function version(r:IncomingMessage){return JSON.stringify([r.headers.etag??null,r.headers['last-modified']??null])}
export async function* readRange(origin:string,name:string,size:number,start:number,end:number,expected:string,signal?:AbortSignal,preview:PreviewMode=false,localAddress?:string){
  const [etag]=JSON.parse(expected);const r=await request(origin,name,`bytes=${start}-${end}`,/^"[^"\r\n]*"$/.test(etag)?etag:undefined,signal,preview,localAddress);
  try{
    if(preview&&[401,403,404].includes(r.statusCode??0))throw Error(`Preview HTTP ${r.statusCode}`);
    if(r.statusCode!==206||!identity(r)||r.headers['content-range']!==`bytes ${start}-${end}/${size}`||r.headers['content-length']!==String(end-start+1))throw Error('bad-range');
   if(version(r)!==expected)throw Error('source-changed');
   let n=0;for await(const chunk of r){n+=chunk.length;if(n>end-start+1)throw Error('bad-range');yield chunk as Buffer}
   if(n!==end-start+1)throw Error('bad-range');
 }finally{r.destroy()}
}
export async function* readFull(origin:string,name:string,size:number,expected?:string,signal?:AbortSignal,phase:'transfer'|'verification'='transfer'){
  const r=await request(origin,name,undefined,undefined,signal);try{
   const length=r.headers['content-length'];
   if(!Number.isSafeInteger(size)||size<=0||r.statusCode!==200||!identity(r)||Number(length)!==size){
     const reported=length===undefined?'missing':/^\d+$/.test(length)&&Number.isSafeInteger(Number(length))?Number(length):'invalid';
     throw Error(`bad-full-response phase=${phase} status=${r.statusCode??'missing'} expected=${size} length=${reported} encoding=${identity(r)?'identity':'non-identity'}`);
   }
    if(expected!==undefined&&version(r)!==expected)throw Error('source-changed');
    let n=0;for await(const chunk of r){n+=chunk.length;if(n>size)throw Error('bad-length');yield chunk as Buffer}
   if(n!==size)throw Error('bad-length');
 }finally{r.destroy()}
}
