// G11: AI Cut 44e672b, MIT, dji_mock_server/opc/state.js:359-362,567
// validates a media handle before setting starred. Native GalleryFavorites.cs:
// 15-32 reuses the camera mark only for an inspected copy. Personal additionally
// binds the verified run and receipt to the file observed in this folder listing.
import {createHash,randomUUID} from 'node:crypto';
import {lstat,open,readFile,link,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {openLibrary} from '../../luna-import/src/library.mts';
import {original} from '../../luna-import/src/index.mts';
import {directory} from '../../luna-import/src/source.mts';
import {listJobs} from '../../luna-import/src/downloads-queue.mts';

function stamp(s){return s.isFile()&&s.dev&&s.ino&&s.birthtimeNs&&s.nlink===1n?[s.dev,s.ino,s.birthtimeNs,s.ctimeNs,s.mtimeNs,s.size].join(':'):null}

// With a selection, inspect that file only. Gallery reads metadata and saved
// attestations only. A changed or unsupported file waits for reinspection.
export async function favoriteProofs({profile,root,role},selected){
  const result=[];
  const groups=Map.groupBy(listJobs(profile).filter(j=>j.root===root&&j.role===role),j=>j.name);
  const lib=openLibrary(profile,role,root,true);
  try{for(const [name,jobs] of groups){
    if(selected!==undefined&&selected!==name||jobs.length!==1||!original(name))continue;
    const [j]=jobs,r=lib.receipt(j.media,name);
    if(j.state!=='Verified'||!j.cameraSerial?.trim()||!j.media?.trim()||!j.version||j.source!==directory+name||!r||r.bytes!==j.sourceBytes||r.bytes!==j.bytes||r.sha256!==j.sha256||!/^[a-f0-9]{64}$/.test(r.sha256))continue;
    const proof={serial:j.cameraSerial,media:j.media,source:j.source,version:j.version,sha256:r.sha256};
    const file=join(root,name),cache=join(profile,'favorite-'+createHash('sha256').update(JSON.stringify([role,root,name])).digest('hex')+'.json');
    try{
      const s=await lstat(file,{bigint:true}),id=stamp(s);if(!id||s.size!==BigInt(r.bytes))continue;
      const record=JSON.stringify([j.id,proof,id]);
      if(selected===undefined){const c=await lstat(cache);if(!c.isFile()||c.nlink!==1||c.size>8192||await readFile(cache,'utf8')!==record)continue}
      else{
        const h=await open(file,'r');try{
          if(stamp(await h.stat({bigint:true}))!==id)continue;
          const sum=createHash('sha256');for await(const chunk of h.createReadStream({autoClose:false}))sum.update(chunk);
          if(sum.digest('hex')!==r.sha256||stamp(await h.stat({bigint:true}))!==id)continue;
        }finally{await h.close()}
        if(stamp(await lstat(file,{bigint:true}))!==id)continue;
        // First inspection pins this run to one physical file. Never replace
        // that pin with a byte-identical namesake, including concurrent probes.
        const tmp=cache+'.'+randomUUID();try{
          await writeFile(tmp,record,{flag:'wx'});
          try{await link(tmp,cache)}catch(e){if(e.code!=='EEXIST')throw e;
            const c=await lstat(cache);if(!c.isFile()||c.nlink!==1||c.size>8192||await readFile(cache,'utf8')!==record)continue}
        }finally{await rm(tmp,{force:true})}
      }
      result.push({name,id,proof,bytes:r.bytes});
    }catch{/* Missing, changed or unreadable evidence is not a link. */}
  }}finally{lib.close()}
  return result;
}
