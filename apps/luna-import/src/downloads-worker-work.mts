import {get,type IncomingMessage} from 'node:http';
import {randomUUID,createHash} from 'node:crypto';
import {open,link,lstat,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {checkOrigin,directory,probeInfo,readFull,readRange} from './source.mts';
import {checkedDir,digest,type openLibrary} from './library.mts';

// A camera can ignore the probe and stream a chunked object. Keep its strong
// validator, but do not invent a size from the listing or from the first EOF.
function request(origin:string,name:string,headers:Record<string,string>,signal?:AbortSignal,localAddress?:string){
  return new Promise<IncomingMessage>((resolve,reject)=>{
    const req=get(checkOrigin(origin)+directory+name,{agent:false,localAddress,signal,headers:{'Accept-Encoding':'identity',...headers}},resolve);
    req.on('error',reject);req.setTimeout(10000,()=>req.destroy(Error('timeout')));
  });
}
async function chunked(origin:string,name:string,range:boolean,signal?:AbortSignal,localAddress?:string){
  const response=await request(origin,name,range?{Range:'bytes=0-0'}:{},signal,localAddress);
  const h=response.headers;
  if(response.statusCode!==200||h['transfer-encoding']!=='chunked'||h['content-length']!==undefined||h['content-range']!==undefined||h['content-encoding']&&h['content-encoding']!=='identity'){
    response.destroy();throw Error('Unproven response length');
  }
  return {response,version:JSON.stringify([h.etag??null,h['last-modified']??null])};
}
export async function probeWork(origin:string,name:string,localAddress?:string){
  try{return await probeInfo(origin,name,undefined,false,localAddress)}catch(e){if(e?.message!=='bad-range')throw e}
  const {response,version}=await chunked(origin,name,true,undefined,localAddress);response.destroy();return {version,size:null};
}
async function* unknownBody(origin:string,name:string,expected:string,signal:AbortSignal,localAddress?:string){
  const {response,version}=await chunked(origin,name,false,signal,localAddress);
  try{if(version!==expected)throw Error('Pinned camera source changed');yield* response;if(!response.complete)throw Error('Incomplete chunked response')}finally{response.destroy()}
}
async function* unknownSuffix(origin:string,name:string,offset:number,expected:string,signal:AbortSignal,localAddress?:string){
  const response=await request(origin,name,{Range:`bytes=${offset}-`,'If-Range':JSON.parse(expected)[0]},signal,localAddress);
  try{
    const h=response.headers,m=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(h['content-range']??'');
    const total=Number(m?.[3]),length=total-offset;
    if(response.statusCode!==206||!m||m[1]!==String(offset)||!Number.isSafeInteger(total)||length<=0||m[2]!==String(total-1)||h['content-length']!==String(length)||h['content-encoding']&&h['content-encoding']!=='identity'||JSON.stringify([h.etag??null,h['last-modified']??null])!==expected)throw Error('Cannot prove resume range');
    let n=0;for await(const chunk of response){n+=chunk.length;if(n>length)throw Error('Invalid suffix length');yield chunk}if(n!==length)throw Error('Incomplete range');
  }finally{response.destroy()}
}
type Progress=(phase:'Transferring'|'Verifying',bytes:number)=>void;
type Saved={id:string,file:string,hash:string};
const stamp=(s:{dev:bigint,ino:bigint})=>`${s.dev}:${s.ino}`;
export async function copyWork(lib:ReturnType<typeof openLibrary>,origin:string,media:string,name:string,pin:{size:number|null,version:string},
  offset:number,saved:string|null,signal:AbortSignal,progress:Progress,checkpoint:(bytes:number,state:string)=>void,localAddress?:string){
  const previous:Saved|undefined=saved?JSON.parse(saved):undefined,id=previous?.id??randomUUID();
  if(!/^[0-9a-f-]{36}$/.test(id)||!Number.isSafeInteger(offset)||offset<0||pin.size!==null&&offset>pin.size)throw Error('Cannot prove resume range');
  const root=lib.root,part=join(root,`.luna-${id}.part`),target=join(root,name);
  checkedDir(root);
  const file=await open(part,previous?'r+':'wx+');
  let bytes=offset,finished=false,identity='';const hash=createHash('sha256');
  async function guard(links:number){checkedDir(root);const s=await lstat(part,{bigint:true});if(!s.isFile()||stamp(s)!==identity||s.nlink!==BigInt(links))throw Error('Working partial ownership changed')}
  try{
    const st=await file.stat({bigint:true});identity=stamp(st);await guard(1);
    if(st.size!==BigInt(offset)||previous&&previous.file!==identity)throw Error('Working checkpoint changed');
    if(offset)for await(const chunk of file.createReadStream({start:0,end:offset-1,autoClose:false}))hash.update(chunk);
    if(previous&&hash.copy().digest('hex')!==previous.hash)throw Error('Working prefix changed');
    const snapshot=()=>checkpoint(bytes,JSON.stringify({id,file:identity,hash:hash.copy().digest('hex')}));
    snapshot();progress('Transferring',bytes);signal.throwIfAborted();
    const full=()=>pin.size===null?unknownBody(origin,name,pin.version,signal,localAddress):readFull(origin,name,pin.size,pin.version,signal);
    const stream=offset&&offset===pin.size?[]:offset?(pin.size===null?unknownSuffix(origin,name,offset,pin.version,signal,localAddress):readRange(origin,name,pin.size,offset,pin.size-1,pin.version,signal,false,localAddress)):full();
    for await(const chunk of stream){
      let n=0;while(n<chunk.length){const {bytesWritten}=await file.write(chunk,n,chunk.length-n,bytes+n);if(!bytesWritten)throw Error('short-write');n+=bytesWritten}
      bytes+=n;hash.update(chunk);await file.sync();snapshot();progress('Transferring',bytes);signal.throwIfAborted();
    }
    if(!bytes)throw Error('Empty source');progress('Verifying',bytes);
    const sha256=hash.digest('hex');await guard(1);if(await digest(part)!==sha256)throw Error('Working copy mismatch');
    const second=createHash('sha256');let checked=0;
    for await(const chunk of full()){checked+=chunk.length;second.update(chunk)}
    if(checked!==bytes||second.digest('hex')!==sha256)throw Error('Source changed during verification');
    await guard(1);if(await lib.inspect(media,name)!=='new')throw Error('Working target changed');
    await link(part,target);await guard(2);
    if(await digest(target)!==sha256)throw Error('Published working copy mismatch');
    lib.record(media,name,bytes,sha256);finished=true;return {bytes,sha256};
  }finally{
    await file.close();
    if(finished){await guard(2);await unlink(part)}
    else if(!previous&&!signal.aborted&&identity){await guard(1);await unlink(part)}
  }
}
