import {createInterface} from 'node:readline/promises';
import {review} from './relocation.mts';
import {sandbox} from './relocation-sandbox.mts';

// A writable session owns the temporary profile it created. Requests cannot
// substitute another profile or a destination outside that session.
export async function runFixtureSession(){
 const f=sandbox(),input=createInterface({input:process.stdin});
 const send=(result:object)=>console.log(JSON.stringify(result));
 let enrolled=false,draft:Awaited<ReturnType<typeof review>>|undefined;
 let controller=new AbortController(),tail=Promise.resolve();
 async function execute(line:string,signal:AbortSignal){
   try{
    const request=JSON.parse(line);
    switch(request.action){
     case 'status':send({state:'status',enrolled,bound:f.bound()});break;
     case 'enroll':
      if(request.path!==f.archive)throw Error('Enrollment requires the current trusted folder');
      f.initialize();enrolled=true;send({state:'enrolled',message:'Archive identity enrolled.'});break;
     case 'review':
      draft=undefined;if(request.path!==f.moved)throw Error('Destination outside this fixture');
      draft=await review(f.profile,f.moved,signal);
      send({state:'review',...draft,message:`${draft.verified} verified, ${draft.absent} absent, ${draft.additional} other files. Binding unchanged.`});break;
     case 'keep':draft=undefined;send({state:'kept',bound:f.bound(),message:'Current folder kept.'});break;
     case 'apply':{
      const selected=draft;draft=undefined;
      if(!selected||request.token!==selected.token)throw Error('Review again');
      await f.confirm(selected,signal);send({state:'applied',bound:f.bound(),message:'Archive folder updated.'});break;
     }
     default:throw Error('Unknown relocation action');
    }
   }catch(e){draft=undefined;if(signal.aborted)send({state:'kept',bound:f.bound(),message:'Current folder kept.'});else send({state:'refused',message:e instanceof Error?e.message:'Relocation refused'})}
 }
 try{
  send({state:'ready',profile:f.profile,current:f.archive,candidate:f.moved});
  for await(const line of input){
   if(line==='interrupt'){controller.abort();controller=new AbortController();continue}
   const signal=controller.signal;tail=tail.then(()=>execute(line,signal));
  }
  controller.abort();await tail;
 }finally{input.close();f.close()}
}
