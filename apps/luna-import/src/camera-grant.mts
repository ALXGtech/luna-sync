import {createSocket} from 'node:dgram';
import {createConnection} from 'node:net';
import {once} from 'node:events';

// One machine-wide reservation, independent of library, user profile and pipe
// lifetime. Never send packets. Process exit closes the socket automatically.
const port=48361;
export const producerPipe='lunabridge-control';
async function authorize(pipe:string){
  const socket=createConnection(`\\\\.\\pipe\\${pipe}`);
  const timeout=setTimeout(()=>socket.destroy(Error('Camera service timed out')),2000);
  try{
    try{await once(socket,'connect')}catch(e){if(e?.code==='ENOENT')return;throw e}
    socket.write('{"Command":"authorize-import"}\n');
    let line='';
    for await(const chunk of socket){
      line+=chunk.toString();if(line.length>4096)throw Error('Invalid camera service reply');
      if(!line.includes('\n'))continue;
      const reply=JSON.parse(line);
      if(reply.Ok!==true||reply.Grant!=='import')throw Error('Camera busy');
      return;
    }
    throw Error('Camera service closed without a grant');
  }finally{clearTimeout(timeout);socket.destroy()}
}
export async function acquireCameraGrant(pipe=producerPipe){
  const guard=createSocket('udp4');
  const release=()=>new Promise<void>(done=>guard.close(done));
  try{
    const ready=once(guard,'listening');guard.bind({address:'127.0.0.1',port,exclusive:true});
    try{await ready}catch(e){if(['EADDRINUSE','EACCES'].includes(e?.code))throw Error('Camera busy',{cause:e});throw e}
    await authorize(pipe);return release;
  }catch(error){await release();throw error}
}
export async function withCameraGrant<T>(work:()=>Promise<T>,pipe=producerPipe){
  const release=await acquireCameraGrant(pipe);
  try{return await work()}finally{await release()}
}
