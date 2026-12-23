import {createHash} from 'node:crypto';
import {lstat,open,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {checkDestinationDir,destination} from './personal-destinations.mjs';
import {findRecycledMatches} from './personal-recycle-restore.mjs';
import {archivePin,directoryIdentity,marker} from '../../luna-import/src/archive-identity.mts';
import {historyPath} from '../../luna-import/src/library.mts';
import {listJobs} from '../../luna-import/src/downloads-queue.mts';
import {directory} from '../../luna-import/src/source.mts';
import {original} from '../../luna-import/src/index.mts';

const stamp=s=>[s.dev,s.ino,s.birthtimeNs,s.ctimeNs,s.mtimeNs,s.size,s.nlink].join(':');
async function matches(path,stat,hash){
  const id=stamp(stat),handle=await open(path,'r');
  try{
    if(stamp(await handle.stat({bigint:true}))!==id)return false;
    const sum=createHash('sha256');for await(const chunk of handle.createReadStream({autoClose:false}))sum.update(chunk);
    return sum.digest('hex')===hash&&stamp(await lstat(path,{bigint:true}))===id;
  }finally{await handle.close()}
}

export async function saveReview(profile,root,names,media,source){
  if(!names.length||names.some(n=>!original(n))||new Set(names.map(n=>n.toLowerCase())).size!==names.length)throw Error('Expected distinct camera originals');
  root=checkDestinationDir(root);
  const route=destination(profile,root,'archive',{existingOnly:true,allowUnbound:true});
  const archive=()=>route?archivePin(route.profile,root):directoryIdentity(root),identity=archive();
  const files=new Map((await readdir(root)).map(n=>[n.toLowerCase(),n]));
  if(!route&&files.has(marker))throw Error('Archive history unavailable');
  const jobs=route?listJobs(route.profile).filter(j=>j.role==='archive'&&j.root===root):[];
  const db=route&&new DatabaseSync(historyPath(route.profile),{readOnly:true});
  const rows=[],pin=createHash('sha256').update(JSON.stringify([root,identity,route?.profile,source]));
  const restoreCheck=[];
  try{
    const receipt=db?.prepare('SELECT * FROM receipts WHERE role=? AND name=?');
    for(const name of names){
      const key=name.toLowerCase(),leaf=files.get(key),path=leaf&&join(root,leaf),s=path&&await lstat(path,{bigint:true});
      const r=receipt?.get('archive',name),reserved=jobs.filter(j=>j.targetKey===key);
      const validHistory=reserved.slice(0,-1).every(x=>x.state==='Verified'&&x.name===name&&x.media===media);
      const j=reserved.at(-1);
      const current=source?.files[rows.length];
      let state='Eligible',resumable=false,restorable=false;
      if(j&&(!validHistory||j.name!==name||j.media!==media))state='Conflict';
      else if(j&&j.state!=='Verified'){
        state=j.state;
        const pinned=j.cameraOrigin==='http://192.168.42.1'&&j.media===media&&!!j.cameraSerial;
        const transientBlocked=j.state==='Blocked'&&j.intent==='New'&&j.bytes==null&&(j.reason==='Camera did not respond'||j.reason==='Camera identity unconfirmed');
        if(pinned&&(j.state==='Paused'||(j.state==='Transfer paused'&&!!j.resumeToken)||transientBlocked))resumable=true;
      }
      else if(s){
        const proven=leaf===name&&s.isFile()&&s.nlink===1n&&r?.media===media&&r.name===name&&r.source===directory+name&&j?.state==='Verified'&&j.source===r.source&&j.version&&j.cameraSerial?.trim()&&j.sourceBytes===r.bytes&&j.bytes===r.bytes&&j.sha256===r.sha256&&s.size===BigInt(r.bytes);
        const sameSource=!source||j?.cameraSerial===source.serial&&j.version===current.version&&j.sourceBytes===current.size;
        state=proven&&sameSource&&await matches(path,s,r.sha256)?'Already saved':'Conflict';
      }else if(r||j){
        state=r?'Previously removed':'Blocked';
        if(r&&r.media===media&&r.bytes>0&&(!source||current?.size===r.bytes)){restorable=true;restoreCheck.push(name)}
      }
      const row={name,state,...(resumable?{resumable:true}:{}),...(restorable?{restorable:true}:{})};
      rows.push(row);pin.update(JSON.stringify([name,state,s&&stamp(s),r,reserved]));
    }
  }finally{db?.close()}
  if(route&&restoreCheck.length){
    const inBin=new Set(findRecycledMatches(route.profile,root,media,restoreCheck));
    for(const row of rows)if(row.restorable&&inBin.has(row.name))row.inRecycleBin=true;
  }
  if(identity!==archive())throw Error('Archive changed');
  return {rows,pin:pin.digest('hex')};
}
