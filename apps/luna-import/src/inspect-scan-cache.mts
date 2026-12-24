import {createHash,randomUUID} from 'node:crypto';
import {type BigIntStats,closeSync,fstatSync,lstatSync,openSync,readFileSync,readSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';

// A change detector, not a content version. A hit can only produce an advisory row.
export function stamp(s:BigIntStats){
  return [s.dev,s.ino,s.birthtimeNs,s.ctimeNs,s.mtimeNs,s.size].join(':');
}
type Hint={stamp:string,sha256:string};
export function scanCache(profile:string,root:string,refresh:boolean){
  const file=join(profile,'inspect-scan-v1.json'), old=new Map<string,Hint>(), next=new Map<string,Hint>();
  const st=lstatSync(file,{throwIfNoEntry:false});
  if(st&&(!st.isFile()||st.nlink!==1))throw Error('Unsafe scan cache');
  if(st){
    try{
      const doc=JSON.parse(readFileSync(file,'utf8'));
      if(doc.version===1&&doc.root===root&&Array.isArray(doc.entries)){
        for(const [path,h] of doc.entries){
          if(typeof path!=='string'||typeof h?.stamp!=='string'||typeof h.sha256!=='string'||!/^[a-f0-9]{64}$/.test(h.sha256))throw Error('Invalid scan cache');
          old.set(path,h);
        }
      }
    }catch{old.clear()} // No usable hints: inspect the bytes normally.
  }
  let bytes=0;
  const buffer=Buffer.allocUnsafe(256*1024);
  function peek(path:string,signature:string):string|undefined{
    const prior=old.get(path);
    return prior?.stamp===signature?prior.sha256:undefined;
  }
  function check(path:string,signature:string){
    const prior=old.get(path);
    if(!refresh&&prior?.stamp===signature)return {hash:prior.sha256,cached:true};
    const measured=next.get(path);
    if(measured)return {hash:measured.sha256,cached:false};
    const full=join(root,path),fd=openSync(full,'r');
    try{
      const start=fstatSync(fd,{bigint:true});
      if(!start.isFile()||stamp(start)!==signature)throw Error('Entry changed');
      const h=createHash('sha256');let length=0;
      for(let n;(n=readSync(fd,buffer,0,buffer.length,null))>0;){bytes+=n;length+=n;h.update(buffer.subarray(0,n))}
      if(BigInt(length)!==start.size||stamp(fstatSync(fd,{bigint:true}))!==signature||stamp(lstatSync(full,{bigint:true}))!==signature)throw Error('Entry changed');
      const hash=h.digest('hex');next.set(path,{stamp:signature,sha256:hash});return {hash,cached:false};
    }finally{closeSync(fd)}
  }
  function finish(inventory:ReadonlyArray<{path:string,signature:string,bytes:number|null}>){
    if(refresh){
      // Keep unrequested hints only for files still present with the same stamp.
      for(const {path,signature,bytes} of inventory){
        const prior=old.get(path);
        if(bytes!==null&&prior?.stamp===signature&&!next.has(path))next.set(path,prior);
      }
      const temp=file+'.'+randomUUID(),fd=openSync(temp,'wx');
      try{
        try{writeFileSync(fd,JSON.stringify({version:1,root,entries:[...next]}))}finally{closeSync(fd)}
        renameSync(temp,file);
      }catch(e){unlinkSync(temp);throw e}
    }
    return bytes;
  }
  return {check,peek,finish};
}
