import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';

// Isolated stages use the same layout under their own package root.
export const partialGuardPath=join(import.meta.dirname,'../desktop-release/PartialGuard.exe');

// CREATE_NEW and rollback disposition use the very same exclusive Windows handle.
// EOF means keep: an unknown commit outcome is not permission to remove a file.
export async function newPartial(root:string,id:string,name:string,profile:string){
 const child=spawn(partialGuardPath,[root,id,name,'create',profile],{windowsHide:true,stdio:['pipe','pipe','ignore']});
 const closed=once(child,'close');closed.catch(()=>{});
 const lines=createInterface({input:child.stdout});
 try{
  const line=(await lines[Symbol.asyncIterator]().next()).value;
  if(line==='exists')throw Error('Partial already exists');
  const m=/^(\d+:[1-9]\d*) (\d+:[1-9]\d*)$/.exec(line??'');if(!m)throw Error('Partial creation unavailable');
  return {parent:m[1],file:m[2],async finish(rollback:boolean){child.stdin.end(rollback?'rollback\n':'keep\n');if((await closed)[0]!==0)throw Error('Partial disposition unconfirmed')}};
 }catch(e){child.stdin.end();await closed;throw e}finally{lines.close()}
}
