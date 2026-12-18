import {mkdtemp,open,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {eligible,lrvKey} from './index.mts';
import {probeInfo,readRange} from './source.mts';

type Clip={path:string,sourceName:string,size:number};
// AI Cut videoKey matching, with exact catalog membership and versioned reads.
export async function withClip(origin:string,name:string,names:string[],lrvs:string[],stop:AbortSignal,root:string,use:(clip:Clip)=>Promise<void>){
 if(!eligible(name)||name.length>255||!names.includes(name))throw Error('selection missing from catalog');
 const matches=lrvs.filter(n=>lrvKey(n)===name.slice(4,-4));
 const sourceName=matches.length===1?matches[0]:name;
 const signal=AbortSignal.any([stop,AbortSignal.timeout(5*60_000)]);
 const {size,version,probeStatus}=await probeInfo(origin,sourceName,signal,true);
 if(probeStatus!==206||!/^"[^"\r\n]+"$/.test(JSON.parse(version)[0]))throw Error('versioned range reads unavailable');
 if(size>512*1024*1024)throw Error('clip exceeds 512 MiB playback limit');
 const dir=await mkdtemp(join(root,'luna-player-')),path=join(dir,name);
 try{
  const file=await open(path,'wx',0o600);
  try{for(let start=0;start<size;start+=4*1024*1024){
   const end=Math.min(size,start+4*1024*1024)-1;
   for await(const bytes of readRange(origin,sourceName,size,start,end,version,signal,true))await file.writeFile(bytes);
  }}finally{await file.close()}
  signal.throwIfAborted();await use({path,sourceName,size});
 }finally{await rm(dir,{recursive:true,force:true,maxRetries:20,retryDelay:100})}
}
