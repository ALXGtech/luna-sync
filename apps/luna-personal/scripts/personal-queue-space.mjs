// Q05-Q08. diamondfsd/luna-ai-cut@44e672b (MIT), electron/media/
// resumableDownloadService.ts:126-145 checks length and content. Personal must
// prove ownership of a prefix without removing, publishing or restarting it.
import {spawnSync} from 'node:child_process';
import {lstatSync,statfsSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {archivePin} from '../../luna-import/src/archive-identity.mts';
import {archiveSpaceReport} from '../../luna-import/src/archive-space.mts';
import {listJobs,openQueue} from '../../luna-import/src/downloads-queue.mts';
import {eligible} from '../../luna-import/src/index.mts';
import {checkedDir,historyPath} from '../../luna-import/src/library.mts';
import {partialGuardPath} from '../../luna-import/src/partial-guard.mts';
import {publicationId} from '../../luna-import/src/resume.mts';
import {directory} from '../../luna-import/src/source.mts';
import {destination} from './personal-destinations.mjs';

const invalid=()=>{throw Error('Archive space recheck unavailable')};
const identity=/^\d+:[1-9]\d*$/;
export function shortage(job){
  return job?.role==='archive'&&job.intent==='New'&&['Blocked','Indeterminate'].includes(job.state)&&
    /^Not enough space(?:: Free [1-9]\d* bytes more)?$/.test(job.reason);
}

function measure(root,remainingBytes){
  return archiveSpaceReport(remainingBytes,statfsSync(root,{bigint:true}));
}

export function recheckSpace(base,row){
  if(row?.role!=='archive')invalid();
  const route=destination(base,row.root,'archive',{existingOnly:true});
  const {profile,root}=route,pin=archivePin(profile,root);
  // Slots have a permanent physical pin. Legacy bindings need enrollment.
  if(root!==row.root||(typeof row.id==='number'&&!JSON.parse(pin)[2]))invalid();
  const q=openQueue(profile,'read');let db;
  try{
    if(!q)invalid();
    q.exec('BEGIN; SELECT count(*) FROM jobs');
    const jobs=listJobs(profile),job=jobs.find(j=>route.displayId(j.id)===row.id);
    if(!shortage(job)||job.state!==row.state||job.name!==row.name||job.root!==root||job.reason!==row.reason||job.sourceBytes!==row.total||
      job.bytes!=null||job.sha256!=null||job.checkpoint!=null||job.saveLrv!==0||!eligible(job.name)||
      job.cameraOrigin!=='http://192.168.42.1'||!job.media||
      job.source!==directory+job.name||job.targetKey!==job.name.toLowerCase()||
      !Number.isSafeInteger(job.sourceBytes)||job.sourceBytes<=0||jobs.some(other=>other.id!==job.id&&
        other.role==='archive'&&other.targetKey===job.targetKey&&other.state!=='Verified'))invalid();
    db=new DatabaseSync(historyPath(profile),{readOnly:true});db.exec('BEGIN');
    const target=join(root,job.name).toLowerCase();
    const id=publicationId(route,job.cameraOrigin,job.media,job.name);
    const version=JSON.parse(job.version);
    if(!Array.isArray(version)||version.length!==2||version.some(v=>v!==null&&typeof v!=='string'))invalid();
    if(db.prepare("SELECT 1 FROM receipts WHERE role='archive' AND name=?").get(job.name))invalid();
    const hasTable=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='partials'").get();
    const record=hasTable&&db.prepare('SELECT checkpoint FROM partials WHERE target=?').get(target);
    if(!record){
      // Blocked precedes importer entry. Prove this target has no published
      // file, orphan stage or competing journal before counting from zero.
      const stat=p=>lstatSync(p,{throwIfNoEntry:false}),dir=join(root,'.luna-import');
      if(job.state!=='Blocked'||stat(target)||
        (hasTable&&db.prepare("SELECT 1 FROM partials WHERE json_extract(checkpoint,'$.id')=? OR target=? COLLATE NOCASE").get(id,target))||
        (stat(dir)&&stat(join(checkedDir(dir),id+'.part'))))invalid();
      const result=measure(root,job.sourceBytes);
      if(archivePin(profile,root)!==pin)invalid();
      return result;
    }
    const j=JSON.parse(record.checkpoint);
    if(!j||j.pending||j.publication||j.id!==id||
      j.name!==job.name||j.origin!==job.cameraOrigin||j.media!==job.media||j.version!==job.version||j.size!==job.sourceBytes||
      !Number.isSafeInteger(j.offset)||j.offset<0||j.offset>=j.size||!identity.test(j.file)||!identity.test(j.parent)||
      !/^[a-f0-9]{64}$/.test(j.sha256))invalid();
    if(db.prepare("SELECT 1 FROM partials WHERE target<>? AND (target=? COLLATE NOCASE OR json_extract(checkpoint,'$.id')=? OR json_extract(checkpoint,'$.file')=?)").get(target,target,j.id,j.file))invalid();

    const result=measure(root,j.size-j.offset);
    // EOF is keep. The native guard rejects published, redirected, linked,
    // substituted or corrupt parts and hashes only the journaled prefix.
    const check=spawnSync(partialGuardPath,[root,j.id,j.name,j.file,String(j.offset),j.sha256,profile],
      {input:'',encoding:'utf8',windowsHide:true});
    const match=/^(\d+:\d+) (\d+)(?: \d+ \d+)?$/.exec(check.stdout?.trim());
    if(check.status!==0||!match||match[1]!==j.parent||BigInt(match[2])<BigInt(j.offset)||
      BigInt(match[2])>=BigInt(j.size)||archivePin(profile,root)!==pin)invalid();
    return result;
  }finally{db?.close();q?.close()}
}
