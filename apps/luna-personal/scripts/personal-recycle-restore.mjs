// Smart Restore helper: inspect and atomically restore verified files from
// Windows $Recycle.Bin before falling back to re-downloading from the camera.
import {createHash} from 'node:crypto';
import {lstatSync,readdirSync,readFileSync,renameSync,unlinkSync} from 'node:fs';
import {open} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {checkedDir,openLibrary} from '../../luna-import/src/library.mts';
import {checkWriterTarget,withArchiveWriter} from '../../luna-import/src/archive-writer.mts';

const MAX_INFO_BYTES=65536;
const MAX_PATH_CHARS=32768;

function normalizeWinPath(p){
  if(typeof p!=='string')return '';
  const stripped=p.startsWith('\\\\?\\')?p.slice(4):p;
  if(!/^[a-z]:[\\/]/i.test(stripped))return '';
  return resolve(stripped);
}

// Parse Windows Vista/7/8 (v1) and Win10/11 (v2) Recycle Bin $I metadata files.
export function parseRecycleInfo(buf){
  if(!Buffer.isBuffer(buf)||buf.length<26)return null;
  const version=buf.readBigInt64LE(0);
  const originalSize=buf.readBigInt64LE(8);
  const deletedAt=buf.readBigUInt64LE(16);
  if(originalSize<0n)return null;
  let rawPath='';
  if(version===2n){
    if(buf.length<28)return null;
    const pathChars=buf.readUInt32LE(24);
    if(pathChars===0||pathChars>MAX_PATH_CHARS)return null;
    const end=28+pathChars*2;
    if(end>buf.length)return null;
    rawPath=buf.subarray(28,end).toString('utf16le');
  }else if(version===1n){
    const end=Math.min(buf.length,544);
    rawPath=buf.subarray(24,end).toString('utf16le');
  }else{
    return null;
  }
  const nul=rawPath.indexOf('\0');
  const trimmed=nul>=0?rawPath.slice(0,nul):rawPath;
  const originalPath=normalizeWinPath(trimmed);
  if(!originalPath)return null;
  return {version:Number(version),originalSize,deletedAt,originalPath};
}

function recycleDirectoriesForRoot(checkedRoot){
  const override=process.env.LUNA_RECYCLE_BIN_ROOT?.trim();
  const base=override?resolve(override):(/^[a-z]:\\/i.test(checkedRoot)?`${checkedRoot.slice(0,2)}\\$Recycle.Bin`:'');
  if(!base)return [];
  const baseStat=lstatSync(base,{throwIfNoEntry:false});
  if(!baseStat||baseStat.isSymbolicLink()||!baseStat.isDirectory())return [];
  const dirs=[];
  if(override)dirs.push(base);
  let entries=[];
  try{entries=readdirSync(base)}catch{return dirs}
  for(const entry of entries){
    const sub=join(base,entry);
    try{
      const st=lstatSync(sub);
      if(!st.isSymbolicLink()&&st.isDirectory())dirs.push(sub);
    }catch{/* Skip inaccessible SID folders. */}
  }
  return dirs;
}

function scanRecycleEntries(checkedRoot,wantedTargets){
  const hits=new Map();
  if(!wantedTargets.size)return hits;
  const dirs=recycleDirectoriesForRoot(checkedRoot);
  for(const dir of dirs){
    let entries;
    try{entries=readdirSync(dir)}catch{continue}
    for(const entry of entries){
      const m=/^\$I(.+)$/i.exec(entry);
      if(!m)continue;
      const iPath=join(dir,entry);
      let iStat;
      try{iStat=lstatSync(iPath)}catch{continue}
      if(iStat.isSymbolicLink()||!iStat.isFile()||iStat.size<26||iStat.size>MAX_INFO_BYTES)continue;
      let buf;
      try{buf=readFileSync(iPath)}catch{continue}
      const info=parseRecycleInfo(buf);
      if(!info)continue;
      const key=info.originalPath.toLowerCase();
      const expected=wantedTargets.get(key);
      if(!expected)continue;
      const rPath=join(dir,'$R'+m[1]);
      let rStat;
      try{rStat=lstatSync(rPath,{bigint:true})}catch{continue}
      if(rStat.isSymbolicLink()||!rStat.isFile()||rStat.nlink!==1n)continue;
      if(rStat.size!==expected.bytes)continue;
      let list=hits.get(key);
      if(!list){list=[];hits.set(key,list)}
      list.push({name:expected.name,iPath,rPath,deletedAt:info.deletedAt,rStat});
    }
  }
  for(const list of hits.values()){
    list.sort((a,b)=>{
      if(b.deletedAt!==a.deletedAt)return b.deletedAt>a.deletedAt?1:-1;
      if(b.rStat.mtimeNs!==a.rStat.mtimeNs)return b.rStat.mtimeNs>a.rStat.mtimeNs?1:-1;
      return b.rPath.localeCompare(a.rPath);
    });
  }
  return hits;
}

function sameFilePin(a,b){
  return Boolean(a&&b&&a.isFile()&&b.isFile()&&!a.isSymbolicLink()&&!b.isSymbolicLink()&&
    a.nlink===1n&&b.nlink===1n&&a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&
    a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs);
}

// Fast read-only scan for inspect: returns the subset of restoreNames that have
// an exact path + byte-size candidate in Windows $Recycle.Bin.
export function findRecycledMatches(profile,root,media,restoreNames){
  if(!Array.isArray(restoreNames)||!restoreNames.length)return [];
  let checkedRoot;
  try{checkedRoot=checkedDir(root)}catch{return []}
  const wanted=new Map();
  let lib;
  try{
    lib=openLibrary(profile,'archive',checkedRoot,true);
    for(const name of restoreNames){
      const r=lib.receipt(media,name);
      if(!r||!Number.isSafeInteger(r.bytes)||r.bytes<0||!/^[a-f0-9]{64}$/.test(r.sha256))continue;
      wanted.set(join(checkedRoot,name).toLowerCase(),{name,bytes:BigInt(r.bytes)});
    }
  }catch{return []}
  finally{lib?.close()}
  if(!wanted.size)return [];
  const hits=scanRecycleEntries(checkedRoot,wanted);
  const matched=new Set();
  for(const list of hits.values())if(list.length)matched.add(list[0].name);
  return restoreNames.filter(n=>matched.has(n));
}

// Verify full SHA-256 of the newest matching $R candidate and atomically move it
// back to join(root, name), removing its paired $I metadata file.
// Returns null if no verified Recycle Bin match exists (caller falls back to camera).
export async function restoreFromRecycleBin(route,media,name,signal){
  if(!route||route.role!=='archive')return null;
  const {profile,root}=route;
  return withArchiveWriter(profile,async()=>{
    const checkedRoot=checkedDir(root);
    checkWriterTarget(profile,checkedRoot);
    if(readdirSync(checkedRoot).some(entry=>entry.toLowerCase()===name.toLowerCase()))return null;
    const destPath=join(checkedRoot,name);
    if(lstatSync(destPath,{throwIfNoEntry:false}))return null;

    let receipt;
    const lib=openLibrary(profile,'archive',checkedRoot,true);
    try{
      if(await lib.inspect(media,name)!=='previously-removed')return null;
      receipt=lib.receipt(media,name);
    }finally{lib.close()}
    if(!receipt||!Number.isSafeInteger(receipt.bytes)||receipt.bytes<0||!/^[a-f0-9]{64}$/.test(receipt.sha256))return null;

    const key=destPath.toLowerCase();
    const wanted=new Map([[key,{name,bytes:BigInt(receipt.bytes)}]]);
    const candidates=scanRecycleEntries(checkedRoot,wanted).get(key)??[];
    for(const candidate of candidates){
      signal?.throwIfAborted();
      let digestHex='';
      let pinned=false;
      const handle=await open(candidate.rPath,'r').catch(()=>null);
      if(!handle)continue;
      try{
        const before=await handle.stat({bigint:true});
        if(!sameFilePin(candidate.rStat,before))continue;
        const hash=createHash('sha256');
        for await(const chunk of handle.createReadStream({autoClose:false,signal}))hash.update(chunk);
        digestHex=hash.digest('hex');
        const after=await handle.stat({bigint:true});
        pinned=sameFilePin(candidate.rStat,after);
      }catch(err){
        if(signal?.aborted)throw err;
        continue;
      }finally{await handle.close()}
      if(!pinned||digestHex!==receipt.sha256)continue;

      const currentR=lstatSync(candidate.rPath,{bigint:true,throwIfNoEntry:false});
      if(!sameFilePin(candidate.rStat,currentR))continue;
      if(lstatSync(destPath,{throwIfNoEntry:false}))return null;
      if(readdirSync(checkedRoot).some(entry=>entry.toLowerCase()===name.toLowerCase()))return null;

      try{
        renameSync(candidate.rPath,destPath);
      }catch{
        continue;
      }
      try{unlinkSync(candidate.iPath)}catch{/* Restored file is already in place. */}
      return {
        name,
        state:'Restored from Recycle Bin',
        bytes:receipt.bytes,
        sha256:receipt.sha256,
        restoredFrom:'recycle-bin',
      };
    }
    return null;
  });
}
