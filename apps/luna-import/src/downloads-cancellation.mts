import {openQueue,listJobs} from './downloads-queue.mts';
import {withArchiveWriter} from './archive-writer.mts';
import {openLibrary} from './library.mts';
import {withCancellationPart} from './partials.mts';

type Pick={id:number,state:string,resumeToken?:string,checkpoint?:number};
export async function confirmTransfers(profile:string,{action,jobs}:{action:string,jobs:Pick[]}){
 if(!['keep','cancel'].includes(action)||!Array.isArray(jobs)||!jobs.length||jobs.some(j=>!Number.isSafeInteger(j?.id)||j.id<=0||!['Queued','Paused','Transfer paused'].includes(j.state))||new Set(jobs.map(j=>j.id)).size!==jobs.length)throw Error('Invalid cancellation snapshot');
 return withArchiveWriter(profile,async()=>{
  const db=openQueue(profile,'update');if(!db)return {stale:true};
  try{
   db.exec('BEGIN IMMEDIATE');
   const rows=new Map(listJobs(profile).map(j=>[j.id,j]));
   for(const j of jobs){const row=rows.get(j.id);if(row?.state!==j.state||j.state==='Transfer paused'&&(row.resumeToken!==j.resumeToken||row.checkpoint!==j.checkpoint))return {stale:true};}
   const parked=jobs.filter(j=>j.state==='Transfer paused');let stale=false;
   async function apply(i:number):Promise<boolean>{
    if(i<parked.length){
     const j=parked[i],row=rows.get(j.id)!,lib=openLibrary(profile,'archive',String(row.root),true);
     try{await withCancellationPart(lib,row,async bytes=>{if(bytes!==j.checkpoint){stale=true;return false}return apply(i+1)})}finally{lib.close()}
    }else{
     for(const j of jobs){
      if(j.state==='Transfer paused'){
       if(action==='cancel')db.prepare("UPDATE runs SET status='Blocked',reason='Cleanup pending' WHERE id=?").run(j.id);
      }else if(action==='cancel')db.prepare('DELETE FROM jobs WHERE id=?').run(j.id);
      else db.prepare("UPDATE jobs SET state='Paused' WHERE id=?").run(j.id);
     }
     db.exec('COMMIT');
    }
    return !stale&&action==='cancel';
   }
   await apply(0);
   if(stale)throw Error('Retained length differs from saved checkpoint. Review temporary files.');
   if(action==='cancel'&&parked.length){
    db.exec('BEGIN IMMEDIATE');for(const j of parked){db.prepare('DELETE FROM runs WHERE id=?').run(j.id);db.prepare('DELETE FROM jobs WHERE id=?').run(j.id)}db.exec('COMMIT');
   }
   return {stale:false,count:jobs.length};
  }finally{db.close()}
 });
}
