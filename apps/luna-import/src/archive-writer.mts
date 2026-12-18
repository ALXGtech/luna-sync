import {AsyncLocalStorage} from 'node:async_hooks';
import {acquireArchiveLock} from './archive-lock.mts';
import {archivePin} from './archive-identity.mts';
import {checkedDir} from './library.mts';

type Scope={profile:string,users:number,release:()=>void,pin?:string};
const context=new AsyncLocalStorage<Scope>();
// Borrow only within the same async operation. Independent jobs have their own
// connection. A callback surviving its scope cannot reuse a closed lease.
export async function withArchiveWriter<T>(profile:string,run:()=>Promise<T>):Promise<T>{
 const key=checkedDir(profile).toLowerCase(),held=context.getStore();
 const scope=held?.users&&held.profile===key?held:{profile:key,users:0,release:acquireArchiveLock(profile,'mutation')};
 scope.users++;
 try{return await context.run(scope,run)}finally{if(!--scope.users)scope.release()}
}
export function checkWriterTarget(profile:string,root:string){
 const scope=context.getStore();
 if(!scope?.users||scope.profile!==checkedDir(profile).toLowerCase())throw Error('Missing archive writer lease');
 const pin=archivePin(profile,root);
 if(scope.pin!==undefined&&scope.pin!==pin)throw Error('Archive binding changed');
  scope.pin=pin;
}

// A retained library or journal handle is not itself a lease.
export function archiveMetadataWrite<T>(profile:string,root:string,write:()=>T):T{
 const held=context.getStore();
 if(held?.users&&held.profile===checkedDir(profile).toLowerCase()){
  checkWriterTarget(profile,root);return write();
 }
 const release=acquireArchiveLock(profile,'mutation');
 try{archivePin(profile,root);return write()}finally{release()}
}
