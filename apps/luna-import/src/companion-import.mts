import {createHash,randomUUID} from 'node:crypto';
import {link,lstat,open,readdir,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {companionMatch,connectCamera,withCatalogSession} from './catalog.mts';
import {checkArchiveSpace} from './archive-space.mts';
import {withArchiveWriter,checkWriterTarget} from './archive-writer.mts';
import {digest,historyPath,type openLibrary} from './library.mts';
import {withTarget} from './resume.mts';
import {directory,probeInfo,readRange} from './source.mts';

// Keep control and media reads in one session. The original receipt proves a
// previous import, not that the group is safe to delete.
export async function importLateLrv(origin:string,media:string,original:string,library:ReturnType<typeof openLibrary>,
  signal?:AbortSignal,connect?:Parameters<typeof withCatalogSession>[1],localAddress?:string,session?:{names:string[],lrvs:string[]}){
  if(library.role!=='archive'||!media.trim())throw Error('invalid-selection');
  if(origin!=='http://192.168.42.1'&&!connect&&!session)throw Error('fixture catalog required');
  if(origin==='http://192.168.42.1'&&!/^[A-Za-z0-9_-]+-internal$/.test(media))throw Error('Camera media mismatch');
  const use=(names:string[],lrvs:string[])=>{
    const match=companionMatch(original,names,lrvs);
    if(match.state!=='matched')throw Error(`companion-${match.state}`);
    return importMatched(origin,media,original,library,match.name,signal,localAddress);
  };
  if(session)return use(session.names,session.lrvs);
  return withCatalogSession(async(catalog,lrvs)=>{
    if(catalog.state!=='ready')throw Error(catalog.error);
    return use(catalog.names,lrvs);
  },connect??(()=>connectCamera(localAddress)));
}

async function importMatched(origin:string,media:string,original:string,library:ReturnType<typeof openLibrary>,name:string,signal?:AbortSignal,localAddress?:string){
  const root=library.root,path=join(root,name),source=directory+name;
  const guard=()=>checkWriterTarget(library.profile,root);
  return withArchiveWriter(library.profile,()=>withTarget(path,async()=>{
    guard();signal?.throwIfAborted();
    const parent=library.receipt(media,original),entries=await readdir(root);
    if(!parent||!entries.includes(original)||!Number.isSafeInteger(parent.bytes)||!(/^[a-f0-9]{64}$/).test(String(parent.sha256)))throw Error('original receipt unavailable');
    const st=await lstat(join(root,original));
    if(!st.isFile()||st.size!==parent.bytes||await digest(join(root,original),signal)!==parent.sha256)throw Error('original receipt mismatch');
    // Keep component history separate: original-only inspect/restore consumers
    // validate the entire receipts table as MP4s. Never claim an existing file.
    const db=new DatabaseSync(historyPath(library.profile));
    try{
      db.exec(`CREATE TABLE IF NOT EXISTS companion_receipts(name TEXT PRIMARY KEY COLLATE NOCASE,
        media TEXT NOT NULL,source TEXT NOT NULL,original TEXT NOT NULL,bytes INTEGER NOT NULL,sha256 TEXT NOT NULL)`);
      const row=db.prepare('SELECT * FROM companion_receipts WHERE name=?').get(name);
      const leaves=entries.filter(n=>n.toLowerCase()===name.toLowerCase());
      if(row||leaves.length){
        if(row&&row.name===name&&row.media===media&&row.source===source&&row.original===original&&leaves.length===1&&leaves[0]===name){
          const st=await lstat(path);
          if(st.isFile()&&st.size===row.bytes&&await digest(path,signal)===row.sha256)return {state:'verified',path,skipped:true};
        }
        throw Error(row&&!leaves.length?'previously-removed':'companion-conflict');
      }
      const {size,version,probeStatus}=await probeInfo(origin,name,signal,true,localAddress);
      if(probeStatus!==206)throw Error('range unavailable');
      await checkArchiveSpace(root,size);guard();
      const part=join(root,randomUUID()+'.part'),file=await open(part,'wx');
      const identity=await file.stat({bigint:true});
      async function checkFile(p:string){
        guard();const st=await lstat(p,{bigint:true});
        if(!st.isFile()||!identity.ino||st.ino!==identity.ino||st.dev!==identity.dev)throw Error('companion target changed');
      }
      try{
        const read=()=>readRange(origin,name,size,0,size-1,version,signal,true,localAddress);
        const first=createHash('sha256');
        for await(const chunk of read()){first.update(chunk);await file.writeFile(chunk)}
        await file.sync();const sha256=first.digest('hex'),second=createHash('sha256');
        for await(const chunk of read())second.update(chunk);
        if(second.digest('hex')!==sha256)throw Error('source-changed');
        await checkFile(part);await link(part,path);await checkFile(path);
        if(await digest(path,signal)!==sha256)throw Error('final copy mismatch');
        await checkFile(path);signal?.throwIfAborted();
        db.prepare('INSERT INTO companion_receipts VALUES(?,?,?,?,?,?)').run(name,media,source,original,size,sha256);
        return {state:'verified',path,bytes:size,sha256,skipped:false};
      }finally{try{await checkFile(part);await unlink(part)}finally{await file.close()}}
    }finally{db.close()}
  }));
}
