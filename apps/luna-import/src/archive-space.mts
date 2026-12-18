import {statfs} from 'node:fs/promises';

export type VolumeStats=(root:string)=>Promise<{bavail:bigint;bsize:bigint}>;

export class ArchiveSpaceError extends Error {
 readonly code='ENOSPC';
 readonly deficitBytes?:number;
 constructor(deficitBytes?:number,options?:ErrorOptions){
  super(deficitBytes===undefined?'Not enough space':`Not enough space: Free ${deficitBytes} bytes more`,options);
  this.deficitBytes=deficitBytes;
 }
}

export function archiveSpaceReport(remainingBytes:number,{bavail,bsize}:Awaited<ReturnType<VolumeStats>>){
 if(typeof bavail!=='bigint'||typeof bsize!=='bigint'||bavail<0n||bsize<=0n)throw Error('Invalid archive volume statistics');
 const freeBytes=Number(bavail*bsize);
 if(!Number.isSafeInteger(freeBytes)||!Number.isSafeInteger(remainingBytes)||remainingBytes<0)throw Error('Unknown archive byte count');
 const deficitBytes=Math.max(0,remainingBytes-freeBytes);
 return {remainingBytes,freeBytes,deficitBytes,ready:deficitBytes===0};
}
export async function checkArchiveSpace(root:string,remaining:number,stats:VolumeStats=p=>statfs(p,{bigint:true})){
 const {deficitBytes}=archiveSpaceReport(remaining,await stats(root));
 if(deficitBytes)throw new ArchiveSpaceError(deficitBytes);
}
