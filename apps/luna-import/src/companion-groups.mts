import {posix} from 'node:path';

// One complete physical inventory from one camera, before gallery filtering.
// verified means fresh matching original and reopened archive length/SHA-256.
// cascadeKnown requires independent firmware evidence, never a filename match.
type Component={medium:string,path:string,requested:boolean,verified?:boolean,cascadeKnown?:boolean};

// Reference: luna-ai-cut 44e672b0, deviceMedia.ts videoKey/livePhotoKey and
// attachRelatedFiles (MIT). Keep the physical inventory instead of hiding proxies.
function describe(file:Component){
  if(!file.medium.trim()||!file.path.startsWith('/')||file.path.includes('\\')||
    file.path.slice(1).split('/').some(p=>!p||p==='.'||p==='..'))throw Error('Invalid physical identity');
  const {dir,name,ext}=posix.parse(file.path);
  const motion=/^(vid|liv|lrv)_(.+)$/i.exec(name);
  const key=JSON.stringify([file.medium,dir,motion?'motion':'stem',(motion?.[2]??name).toLowerCase()]);
  const role=/^\.jpe?g$/i.test(ext)?'image':/^\.dng$/i.test(ext)?'raw':
    motion&&/^\.mp4$/i.test(ext)?'video':motion?.[1].toLowerCase()==='lrv'&&/^\.lrv$/i.test(ext)?'proxy':'unknown';
  return {file,key,role};
}

export function classifyCompanionGroups(files:readonly Component[],options:{requireVerified?:boolean}={}){
  const requireVerified=options.requireVerified!==false;
  const groups=Map.groupBy(files.map(describe),member=>member.key);
  return Array.from(groups.values(),members=>{
    const roles=members.map(m=>m.role), blockers=new Set<string>();
    if(roles.includes('unknown'))blockers.add('Unknown component');
    if((roles.includes('proxy')&&!roles.includes('video')&&!roles.includes('image'))||
      (roles.includes('raw')&&!roles.includes('image')))blockers.add('Orphan companion');
    if(new Set(roles).size!==roles.length)blockers.add('Ambiguous components');
    if(members.some(m=>m.file.cascadeKnown!==true))blockers.add('Unknown cascade');
    if(requireVerified&&members.some(m=>m.file.verified!==true))blockers.add('Unverified component');
    const physicalPaths=members.map(m=>m.file.path);
    const requestedPaths=members.filter(m=>m.file.requested).map(m=>m.file.path);
    return {medium:members[0].file.medium,physicalPaths,requestedPaths,
      possibleLossPaths:requestedPaths.length?[...physicalPaths]:[],blockers:[...blockers]};
  });
}
