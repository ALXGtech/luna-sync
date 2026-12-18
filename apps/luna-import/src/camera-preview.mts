import {createServer} from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {companionMatch} from './catalog.mts';
import {directory,probeInfo,readRange} from './source.mts';

const decode=promisify(execFile), block=256*1024, budget=12*1024*1024;

// Decoder gets a single opaque loopback resource. Validate a complete bounded
// camera response before handing any of it to the decoder.
export async function preview(origin:string,name:string,names:string[],stop:AbortSignal,timeoutMs=30000,lrvs:string[]=[],candidate?:string){
 const match=companionMatch(name,names,lrvs);
 const source=match.state==='matched'?'lrv':'original',sourceName=match.state==='matched'?match.name:name;
  const cancel=new AbortController(),deadline=AbortSignal.timeout(timeoutMs),signal=AbortSignal.any([stop,cancel.signal,deadline]);
  let bytes=0,requests=1,activeReads=0;
  function failed(e:unknown,stage:string):never{
   if(stop.aborted)throw stop.reason;
   const reason=cancel.signal.aborted?cancel.signal.reason:e;
    if(deadline.aborted||(reason instanceof Error&&reason.message==='timeout'))throw Error(`preview timeout: ${stage}; source=${source}; name=${sourceName}; requests=${requests}; bytes=${bytes}`,{cause:reason});
   throw reason;
  }
  const {size,version,probeStatus}=await probeInfo(origin,sourceName,signal,true).catch(e=>failed(e,'probe'));
  if(probeStatus!==206||!/^"[^"\r\n]+"$/.test(JSON.parse(version)[0]))throw Error('versioned range reads unavailable');
  signal.throwIfAborted();
  const pin=createHash('sha256').update(JSON.stringify([origin,name,source,directory+sourceName,size,version])).digest('hex');
  if(candidate===pin)return {gif:Buffer.alloc(0),bytes:1,requests:1,size,source,sourceName,pin,hit:true};
  const path='/'+randomUUID()+'.mp4';bytes=1;let reserved=1;
 const cache=new Map<number,Buffer>();
 async function page(start:number){
  const cached=cache.get(start);if(cached)return cached;
  const end=Math.min(size,start+block)-1,n=end-start+1;
  if(reserved+n>budget)throw Error('camera preview byte limit reached');reserved+=n;requests++;
    const chunks=[];activeReads++;try{for await(const chunk of readRange(origin,sourceName,size,start,end,version,signal,true)){chunks.push(chunk);bytes+=chunk.length}}catch(e){failed(e,'media read')}finally{activeReads--}
  const data=Buffer.concat(chunks);if(cache.size>=16)cache.delete(cache.keys().next().value!);cache.set(start,data);return data;
 }
 const server=createServer(async(q,r)=>{
  const m=/^bytes=(\d+)-(\d+)$/.exec(q.headers.range??'');
  if(q.method!=='GET'||q.url!==path||!m){r.writeHead(403).end();return}
  const a=Number(m[1]),b=Math.min(size-1,Number(m[2])),n=b-a+1;
  if(!Number.isSafeInteger(n)||n<=0||n>block){r.writeHead(416).end();return}
  try{
   const chunks=[];for(let start=Math.floor(a/block)*block;start<=b;start+=block){const data=await page(start);chunks.push(data.subarray(Math.max(0,a-start),b-start+1))}
   r.writeHead(206,{'Content-Type':'video/mp4','Content-Length':n,'Content-Range':`bytes ${a}-${b}/${size}`,'Accept-Ranges':'bytes'});r.end(Buffer.concat(chunks));
  }catch(e){cancel.abort(e);r.destroy()}
 });
 try{
  await new Promise<void>((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok)});
  const address=server.address();if(!address||typeof address==='string')throw Error('preview unavailable');
  const url=`http://127.0.0.1:${address.port}${path}`;
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>! /^(?:https?_proxy|all_proxy|ffreport)$/i.test(k)));
  const {stdout:gif}=await decode('ffmpeg',['-nostdin','-hide_banner','-v','error','-xerror','-protocol_whitelist','http,tcp','-seekable','1','-request_size',String(block),'-initial_request_size',String(block),'-analyzeduration','1','-probesize','32768','-f','mov','-threads','2','-i',url,'-map','0:v:0','-an','-t','1','-vf','fps=10,scale=480:320:force_original_aspect_ratio=decrease','-loop','0','-f','gif','pipe:1'],{env,signal,encoding:'buffer',windowsHide:true,maxBuffer:5*1024*1024});
  signal.throwIfAborted();if(gif.length<14||gif[gif.length-1]!==0x3b)throw Error('incomplete preview');
    return {gif,bytes,size,requests,source,sourceName,pin,hit:false};
  }catch(e){failed(e,activeReads?'media read':'decoder')}finally{cancel.abort();server.close();server.closeAllConnections()}
}
