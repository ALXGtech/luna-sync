// SET-05: a selection points at a namespace; it never edits that namespace's roots.
import {DatabaseSync} from 'node:sqlite';
import {accessSync,constants,mkdirSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {checkedDir,disjoint,historyPath,openLibrary} from './library.mts';
import {acquireArchiveLock} from './archive-lock.mts';
import {archivePin,directoryIdentity} from './archive-identity.mts';

type Role='work'|'archive';
function namespace(profile:string,role:string,id:string){
  if(role!=='work'&&role!=='archive')throw Error('Invalid library role');
  if(!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id))throw Error('Invalid binding identity');
  return join(profile,`library-${role}-${id}`);
}
// trustedPhysical must come from the original setup, never from a folder picker.
export function enrollLegacyBinding(profile:string,role:Role,path:string,trustedPhysical:string){
  disjoint(profile,path);
  profile=checkedDir(profile);const root=checkedDir(path);
  openLibrary(profile,role,root,true).close();
  const release=acquireArchiveLock(profile,'relocation');
  try{
    const db=new DatabaseSync(historyPath(profile));
    try{
      db.exec('BEGIN IMMEDIATE');
      if(role==='archive')archivePin(profile,root);
      if(db.prepare('SELECT path FROM roots WHERE role=?').get(role)?.path!==root||directoryIdentity(root)!==trustedPhysical)throw Error('Wrong original library');
      db.exec('CREATE TABLE IF NOT EXISTS binding_legacy(role TEXT PRIMARY KEY,root TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,spacePhysical TEXT NOT NULL) STRICT');
      db.prepare('INSERT INTO binding_legacy VALUES(?,?,?,?) ON CONFLICT(role) DO NOTHING').run(role,root,trustedPhysical,directoryIdentity(profile));
      const saved=db.prepare('SELECT * FROM binding_legacy WHERE role=?').get(role);
      if(saved?.root!==root||saved.physical!==trustedPhysical||saved.spacePhysical!==directoryIdentity(profile))throw Error('Legacy enrollment conflict');
      db.exec('COMMIT');
    }finally{db.close()}
  }finally{release()}
}
// Enumerate queue stores after restart, including stores for offline media folders.
export function queueProfiles(profile:string){
  profile=checkedDir(profile);
  const db=new DatabaseSync(historyPath(profile),{readOnly:true});
  try{
    const exists=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='binding_history'").get();
    return [profile,...(exists?db.prepare('SELECT role,id,spacePhysical FROM binding_history ORDER BY seq').all().map(r=>{
      const space=namespace(profile,String(r.role),String(r.id));
      if(directoryIdentity(space)!==r.spacePhysical)throw Error('Library namespace replaced');
      return space;
    }):[])];
  }finally{db.close()}
}
function inventory(profile:string,role:Role,jobRoot?:string){
  if(role!=='work'&&role!=='archive')throw Error('Invalid library role');
  const db=new DatabaseSync(historyPath(profile),{readOnly:true});
  try{
    db.exec('BEGIN');
    const roots=db.prepare('SELECT role,path FROM roots').all();
    const legacy=roots.find(r=>r.role===role);
    if(!legacy)throw Error('Initialize the original library first');
    const enrolled=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='binding_legacy'").get()&&db.prepare('SELECT * FROM binding_legacy WHERE role=?').get(role);
    if(!enrolled||enrolled.root!==legacy.path||enrolled.spacePhysical!==directoryIdentity(profile))throw Error('Trusted legacy enrollment required');
    const rows=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='binding_history'").get()
      ?db.prepare('SELECT * FROM binding_history ORDER BY seq').all():[];
    const history=rows.filter(r=>r.role===role);
    const selected=jobRoot===undefined?history.at(-1):history.find(r=>String(r.root).toLowerCase()===jobRoot.toLowerCase());
    if(jobRoot!==undefined&&!selected&&String(legacy.path).toLowerCase()!==jobRoot.toLowerCase())throw Error('Unknown saved root');
    const id=selected?String(selected.id):'legacy';
    const root=String(selected?.root??legacy.path),space=selected?namespace(profile,role,id):profile;
    if(selected&&directoryIdentity(space)!==selected.spacePhysical)throw Error('Library namespace replaced');
    const physical=directoryIdentity(root);
    const pin=selected?.physical??enrolled.physical;
    if(physical!==pin)throw Error('Library folder replaced');
    if(role==='archive')archivePin(space,root);
    else openLibrary(space,role,root,true).close();
    return {active:{id,role,profile:space,root,physical},reserved:[profile,...roots.map(r=>String(r.path)),...rows.map(r=>String(r.root))],
      reservedPhysical:[...db.prepare('SELECT physical FROM binding_legacy').all(),...rows].map(r=>r.physical)};
  }finally{db.close()}
}
export function currentBinding(profile:string,role:Role){return inventory(checkedDir(profile),role).active}
export function bindingForJob(profile:string,role:Role,savedRoot:string){return inventory(checkedDir(profile),role,savedRoot).active}
export function reviewBinding(profile:string,role:Role,candidate:string){
  profile=checkedDir(profile);
  const {active,reserved,reservedPhysical}=inventory(profile,role);
  disjoint(profile,candidate); // Require absolute drive paths before canonicalization.
  const root=checkedDir(candidate);
  for(const path of reserved)disjoint(path,root);
  accessSync(root,constants.R_OK|constants.W_OK);
  if(readdirSync(root).length)throw Error('Independent library needs an empty folder');
  const physical=directoryIdentity(root);
  if(reservedPhysical.includes(physical))throw Error('Directory already belongs to a library');
  return {profile,profilePhysical:directoryIdentity(profile),role,root,physical,previousId:active.id,previousPhysical:active.physical,previousRoot:active.root};
}
type Review=ReturnType<typeof reviewBinding>;
export function recheckBinding(review:Review){
  const now=reviewBinding(review.profile,review.role,review.root);
  for(const k of Object.keys(now) as (keyof Review)[])if(now[k]!==review[k])throw Error('Library review expired');
  return now;
}
export function applyBinding(review:Review){
  const {profile,role}=review,release=acquireArchiveLock(profile,'relocation');
  let releaseSpace:(()=>void)|undefined;
  try{
    const {root,physical}=recheckBinding(review);
    if(review.previousId!=='legacy')releaseSpace=acquireArchiveLock(namespace(profile,role,review.previousId),'relocation');
    const id=randomUUID(),space=namespace(profile,role,id);
    mkdirSync(space); // Never reuse an unreferenced namespace after an interrupted apply.
    const spacePhysical=directoryIdentity(space);
    openLibrary(space,role,root).close();
    const db=new DatabaseSync(historyPath(profile));
    try{
      db.exec('BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS binding_history(seq INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,role TEXT NOT NULL,root TEXT COLLATE NOCASE UNIQUE NOT NULL,physical TEXT UNIQUE NOT NULL,originalPhysical TEXT NOT NULL,spacePhysical TEXT NOT NULL) STRICT');
      recheckBinding(review);
      if(directoryIdentity(space)!==spacePhysical)throw Error('Library namespace replaced');
      db.prepare('INSERT INTO binding_history(id,role,root,physical,originalPhysical,spacePhysical) VALUES(?,?,?,?,?,?)').run(id,role,root,physical,review.previousPhysical,spacePhysical);
      db.exec('COMMIT');
    }finally{db.close()}
    return {id,role,profile:space,root,physical};
  }finally{try{releaseSpace?.()}finally{release()}}
}
