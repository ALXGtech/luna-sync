// Q08: diamondfsd/luna-ai-cut@44e672b, MIT, resumableDownloadService.ts
// fileSha256:44-63 and rangeStartsAt:85-95. Personal additionally binds the
// reviewed prefix to a physical archive, journal and unreserved queue target.
import {join} from 'node:path';
import {archiveRoots,destination} from './personal-destinations.mjs';
import {archivePin} from '../../luna-import/src/archive-identity.mts';
import {openLibrary} from '../../luna-import/src/library.mts';
import {openQueue} from '../../luna-import/src/downloads-queue.mts';
import {reviewPartials,restartSnapshot,manage} from '../../luna-import/src/partials.mts';
import {withArchiveWriter,checkWriterTarget} from '../../luna-import/src/archive-writer.mts';
import {checkArchiveSpace} from '../../luna-import/src/archive-space.mts';
import {importOne} from '../../luna-import/src/import.mts';
import {cameraInterface} from '../../luna-import/src/source.mts';

function binding(base,root){
  const {profile,displayId}=destination(base,root,'archive',{existingOnly:true}),pin=archivePin(profile,root);
  if(typeof displayId(1)==='number'&&!JSON.parse(pin)[2])throw Error('Archive identity unavailable');
  return {profile,pin};
}
export async function review(base){
  const result=[];
  for(const root of archiveRoots(base)){
    try{
      const {profile,pin}=binding(base,root),lib=openLibrary(profile,'archive',root,true);
      try{
        const {rows}=await reviewPartials(lib);
        for(const row of rows){
          const {token,...display}=row,item={...display,root,pin,suggested:false};
          if(token){
            const proof=await withArchiveWriter(profile,async()=>{
              const q=openQueue(profile,'read');if(!q)return;q.close();
              const j=lib.journal(join(root,row.name).toLowerCase()).load();
              if(j?.origin&&j.media)return restartSnapshot(lib,j.origin,j.media,row.name);
            });
            if(proof?.token===token)Object.assign(item,{token,suggested:row.suggested});
            else item.state='Protected or unavailable';
          }
          result.push(item);
        }
      }finally{lib.close()}
    }catch{result.push({root,state:'Not checked',suggested:false})}
  }
  return result;
}
export async function decide(base,action,row,address){
  const stale=()=>{throw Error('Temporary file changed. Review again.')};
  if(!row?.token||!['discard','cleanup','recover'].includes(action))stale();
  const current=(await review(base)).find(r=>r.root===row.root&&r.name===row.name);
  if(current?.token!==row.token||current.pin!==row.pin||action==='cleanup'&&!current.suggested)stale();
  const {root,name,token}=current,{profile,pin}=binding(base,root);if(pin!==current.pin)stale();
  const lib=openLibrary(profile,'archive',root,true);
  try{
    if(action!=='recover')return await manage(lib,name,token);
    return await withArchiveWriter(profile,async()=>{
      checkWriterTarget(profile,root);
      const j=lib.journal(join(root,name).toLowerCase()).load();
      if(!j||(await restartSnapshot(lib,j.origin,j.media,name))?.token!==token)stale();
      await checkArchiveSpace(root,j.size-j.offset);
      return cameraInterface.run(j.origin==='http://192.168.42.1'?address():undefined,()=>importOne(j.origin,j.media,name,lib));
    });
  }finally{lib.close()}
}
