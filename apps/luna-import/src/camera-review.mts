import {posix} from 'node:path';
import {classifyCompanionGroups,isStrictVidLrvPair} from './companion-groups.mts';
import {isDeepStrictEqual} from 'node:util';

type File = {path:string,version:string,medium?:string,favorite:boolean|null,verified?:boolean,cascadeKnown?:boolean};
type Library = {root:string,complete:boolean,unmappedUnknown?:boolean,missing?:string[],copies:{source:string,version:string,target:string}[]};
type Origin = {camera:string,media:string,revision:number,source:string,version:string,bytes:number,sha256:string};
type Scene = {camera:string,media:string,revision:number,complete:boolean,files:File[],origins?:Origin[],
  working:Library,archive:Library,jobs:{id?:number|string,source:string,role:string,state:string,camera?:string,media?:string,version?:string}[]};
type Selection = {mode:'selected'|'except-favorites'|'synced',visible:string[],selected:string[],unchecked:string[],allowUnsavedManual?:boolean,allowDisposableProxy?:boolean};
const roles=['working','archive'] as const;
const key=(p:string)=>p.normalize('NFKC').toLowerCase();
const text=(s:unknown)=>typeof s==='string' && s.trim().length>0;
const physical=(p:string)=>text(p)&&p.startsWith('/')&&!p.includes('\\')&&p.slice(1).split('/').every(x=>x&&x!=='.'&&x!=='..');

function presence(lib:Library,f:File){
  const matches=lib.copies.filter(c=>key(c.source)===key(f.path));
  const c=matches[0];
  if(lib.complete!==true || !text(lib.root))return {state:'Not checked' as const,reason:'Folder scan incomplete'};
  if(!c)return lib.unmappedUnknown&&!lib.missing?.includes(f.path)?{state:'Not checked' as const,reason:'No proven copy mapping'}:{state:'Missing' as const};
  if(matches.length!==1 || c.source!==f.path || c.version!==f.version || !text(c.target) ||
    lib.copies.filter(x=>key(x.target)===key(c.target)).length!==1)return {state:'Not checked' as const,reason:'Ambiguous copy identity'};
  return {state:'Found' as const,target:c.target};
}
const totals=()=>({Found:0,Missing:0,'Not checked':0});

export function review(s:Scene,q:Selection,archiveDigests:ReadonlySet<string>=new Set()){
  if(!text(s.camera)||!text(s.media)||!Number.isSafeInteger(s.revision)||!Array.isArray(s.jobs)||
    !['selected','except-favorites','synced'].includes(q.mode)||
    (q.allowUnsavedManual!==undefined&&typeof q.allowUnsavedManual!=='boolean')||
    (q.allowDisposableProxy!==undefined&&typeof q.allowDisposableProxy!=='boolean')||
    ![q.visible,q.selected,q.unchecked].every(x=>Array.isArray(x)&&x.every(physical)))throw Error('Invalid review input');
  if(s.jobs.some(j=>!physical(j.source)||!roles.includes(j.role as typeof roles[number])||!text(j.state)||
    [j.camera,j.media,j.version].some(pin=>pin!==undefined&&!text(pin))))throw Error('Invalid dependency');
  const visible=new Set(q.visible),selected=new Set(q.selected),unchecked=new Set(q.unchecked);
  const requested=(f:File)=>!unchecked.has(f.path)&&(q.mode==='selected'?
    visible.has(f.path)&&selected.has(f.path):f.favorite===false);
  if(s.files.some(f=>f.medium!==undefined&&f.medium!==s.media))throw Error('Mixed media in camera scan');
  const aliases=Map.groupBy(s.files,f=>key(f.path));
  const files=new Map(s.files.map(f=>[f.path,f]));
  const allowUnsaved=q.mode!=='synced'&&q.allowUnsavedManual===true;
  const lossPlans=classifyCompanionGroups(s.files.map(f=>({path:f.path,medium:s.media,requested:requested(f),
    verified:f.verified,cascadeKnown:f.cascadeKnown})),{requireVerified:!allowUnsaved,allowDisposableProxy:q.allowDisposableProxy===true}).filter(g=>g.requestedPaths.length);
  const rows=[];
  for(const plan of lossPlans){
    const members=plan.physicalPaths.map(path=>files.get(path)!);
    const disposablePair=q.allowDisposableProxy===true&&isStrictVidLrvPair(members);
    const isDisposableProxy=(f:File)=>disposablePair&&/^lrv_[^/]+\.lrv$/i.test(posix.basename(f.path));
    const id=JSON.stringify([plan.medium,...plan.physicalPaths]);
    const reasons=new Set(plan.blockers);
    if(s.complete!==true)reasons.add('Incomplete camera catalog');
    for(const f of members){
      if(!physical(f.path)||!text(f.version)||aliases.get(key(f.path))!.length!==1)reasons.add('Ambiguous physical identity');
      if(unchecked.has(f.path))reasons.add('Unchecked group member');
      if(q.mode!=='selected'&&f.favorite!==false)reasons.add('Favorite or unknown favorite status');
    }
    if(q.mode==='synced'&&members.some(f=>!isDisposableProxy(f)&&!archiveDigests.has(f.path)))reasons.add('Archive length or SHA-256 not proven for every affected path');
    // Older scenes supply already scoped jobs without pins. Keep blocking those conservatively.
    const deps=s.jobs.filter(j=>(j.camera===undefined||j.camera===s.camera)&&(j.media===undefined||j.media===s.media)&&
      members.some(f=>key(f.path)===key(j.source)&&(j.version===undefined||j.version===f.version))&&j.state!=='Verified'&&j.state!=='Cancelled');
    if(deps.length)reasons.add(`Needed by ${deps.length} downloads: ${deps.map(j=>`${j.role} ${j.source} ${j.state}`).sort().join(', ')}`);
    const evidence=members.map(f=>({f,working:presence(s.working,f),archive:presence(s.archive,f)}));
    // D05: synced auto-cleanup always requires verified archive originals; manual modes may opt in with explicit copy-risk warning.
    if(!allowUnsaved&&evidence.some(e=>!isDisposableProxy(e.f)&&e.archive.state!=='Found'))reasons.add('Archive original missing or not checked');
    if(evidence.some(e=>e.working.reason==='Ambiguous copy identity'))reasons.add('Ambiguous working copy identity');
    for(const {f,working,archive} of evidence)rows.push({path:f.path,version:f.version,favorite:f.favorite??null,verified:f.verified===true,group:id,requested:requested(f),reasons:[...reasons],
      downloads:deps.filter(j=>key(j.source)===key(f.path)).map(j=>({...(j.id===undefined?{}:{id:j.id}),role:j.role,source:j.source,state:j.state})).sort((a,b)=>a.role.localeCompare(b.role)||a.state.localeCompare(b.state)),
      working,archive});
  }
  const copies={working:totals(),archive:totals()},eligible=rows.filter(r=>!r.reasons.length);
  for(const r of rows)for(const role of roles)copies[role][r[role].state]++;
  const risk=(r:typeof rows[number])=>Number(r.working.state==='Found')+Number(r.archive.state==='Found');
  rows.sort((a,b)=>risk(a)-risk(b)||a.path.localeCompare(b.path,'en',{numeric:true}));
  const warnings=roles.flatMap(role=>[
    ...(copies[role].Missing?[`${role}: ${copies[role].Missing} missing from ${s[role].root}`]:[]),
    ...(copies[role]['Not checked']?[`${role}: ${copies[role]['Not checked']} could not be checked in ${s[role].root}`]:[])
  ]);
  return {state:'Review' as const,revision:s.revision,camera:s.camera,media:s.media,selection:structuredClone(q),
    scope:q.mode==='selected'?'Selected visible items':'Entire camera, including items hidden by filters',
    roots:{working:s.working.root,archive:s.archive.root},lossPlans,rows,copies,warnings,count:eligible.length,
    outsideFilter:eligible.filter(r=>!visible.has(r.path)).length};
}
type Review=ReturnType<typeof review>;

// Queue drill-down for the protected sources. Availability is evidence, never a queue command.
export function checkDependencies(prior:Review,scan:Scene){
  const fresh=scan.complete===true&&scan.camera===prior.camera&&scan.media===prior.media&&
    Number.isSafeInteger(scan.revision)&&scan.revision>prior.revision;
  return prior.rows.flatMap(row=>{
    const hits=fresh?scan.files.filter(f=>key(f.path)===key(row.path)):[];
    const availability=!fresh?'Not checked':!hits.length?'Source missing':hits.length!==1||!text(hits[0].version)?'Not checked':
      hits[0].path===row.path&&hits[0].version===row.version?'Source present':'Source changed';
    return row.downloads.map(job=>({...job,availability}));
  });
}

// Offline fault injection. Prefix counts requested paths, not possible cascade losses.
export function simulate(prior:Review,s:Scene,prefix:number,acceptRisk:boolean,archiveDigests?:ReadonlySet<string>){
  if(prior.state!=='Review'||!Number.isSafeInteger(prior.revision)||s.revision<=prior.revision)throw Error('New preflight scan required');
  const fresh=review(s,prior.selection,archiveDigests);
  if(!isDeepStrictEqual({...prior,revision:s.revision},fresh))return {state:'Review again' as const,review:fresh};
  const requested=fresh.rows.filter(r=>!r.reasons.length&&r.requested);
  if(!requested.length||!Number.isSafeInteger(prefix)||prefix<0||prefix>requested.length)throw Error('Empty selection or invalid simulated prefix');
  if(fresh.selection.mode!=='synced'&&acceptRisk!==true&&fresh.rows.some(r=>!r.reasons.length&&(r.working.state!=='Found'||r.archive.state!=='Found')))throw Error('Explicit copy risk acceptance required');
  return {state:'Recorded' as const,review:fresh,attempted:requested.slice(0,prefix).map(r=>r.path),acceptRisk};
}
type Journal=Extract<ReturnType<typeof simulate>,{state:'Recorded'}>;
export function reconcile(j:Journal,s?:Scene){
  if(j.state!=='Recorded')throw Error('Expected simulation journal');
  const r=j.review,groups=new Set(r.rows.filter(x=>j.attempted.includes(x.path)).map(x=>x.group));
  const valid=s&&s.complete===true&&s.camera===r.camera&&s.media===r.media&&Number.isSafeInteger(s.revision)&&s.revision>r.revision;
  const seen=valid?Map.groupBy(s.files,f=>key(f.path)):new Map<string,File[]>();
  const rows=r.rows.map(x=>{
    const sent=j.attempted.includes(x.path),possible=groups.has(x.group),hits=seen.get(key(x.path))??[];
    const status=x.reasons.length?'Skipped':!possible?'Not sent':!s?'Checking result':!valid?'Result unknown':
      hits.length===0?'Absent after deletion':hits.length!==1||!text(hits[0].version)?'Result unknown':
      hits[0].path!==x.path||hits[0].version!==x.version?'Item changed':'Still present';
    return {path:x.path,version:x.version,sent,status,reasons:x.reasons};
  });
  const counts:Record<string,number>={};for(const x of rows)counts[x.status]=(counts[x.status]??0)+1;
  return {state:Object.keys(counts).length>1?'Partially completed':rows[0]?.status,counts,rows};
}
