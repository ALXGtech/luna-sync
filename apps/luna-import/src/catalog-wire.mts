// Read-only adaptation of diamondfsd/luna-ai-cut (MIT), rev 44e672b0b4117a449fc5128ccab1a9bf8233cfe1:
// electron/devices/insta360/{insta360TcpProtocol,insta360TcpCodec,insta360TcpFileList}.ts
// License: ../third-party/luna-ai-cut/LICENSE. Read-only commands only.
import {createConnection,isIPv4,type Socket} from 'node:net';
import {once} from 'node:events';

// connectSocket (insta360TcpProtocol.ts:82-121) binds the requested address.
// NET01 also checks the connected endpoint before releasing it to the protocol.
export async function openBoundControl(localAddress:string,host='192.168.42.1',port=6666,
  dial:(options:{host:string,port:number,localAddress:string})=>Socket=createConnection){
  if(!isIPv4(localAddress)||localAddress==='0.0.0.0')throw Error('invalid-interface');
  const socket=dial({host,port,localAddress});
  const deadline=setTimeout(()=>socket.destroy(Error('catalog-timeout')),8000);
  try{
    await once(socket,'connect');
    if(socket.localAddress!==localAddress)throw Error('interface-mismatch');
    return socket;
  }catch(error){socket.destroy();throw error}
  finally{clearTimeout(deadline)}
}

export function frameChecksum(data:Buffer){
  let crc=-1;
  for(const byte of data) {
    crc^=byte;
    for(let bit=0;bit<32;bit++) crc=(crc<<1)^(crc<0?0x04c11db7:0);
  }
  return crc>>>0;
}
function packet(type:number, seq:number, payload:Buffer) {
  const b=Buffer.concat([Buffer.from('UCD2'),Buffer.from([1,12,type,seq]),payload,Buffer.alloc(4)]);
  b.writeUInt32LE(frameChecksum(b.subarray(0,-4)),b.length-4);
  return b;
}
export const greeting=(sequence=0x24)=>packet(5,sequence,Buffer.alloc(4));
// GET_OPTIONS, only SERIAL_NUMBER. Separate request ID from all list pages.
export function serialRequest(){
  return optionRequest(15,512);
}
export function optionRequest(option:11|15,id:number){
  return optionsRequest([option],id);
}
export function optionsRequest(options:readonly number[],id:number){
  if(!options.length||options.some(o=>!Number.isInteger(o)||o<0))throw Error('invalid-options');
  const body=Buffer.concat(options.map(o=>Buffer.concat([Buffer.from([0x08]),wireVarint(o)])));
  const header=Buffer.alloc(13);header.writeUInt32LE(body.length+9,0);header.writeUInt16LE(8,4);
  header[6]=2;header.writeUInt16LE(id,7);header.writeUInt32LE(0x8000,9);
  return packet(4,0x90,Buffer.concat([header,body]));
}
export const telemetryRequest=()=>optionsRequest([11,20,176,177,180],513);
// Reference: diamondfsd/luna-ai-cut (MIT), rev 44e672b0b4117a449fc5128ccab1a9bf8233cfe1:
// electron/devices/insta360/insta360DeleteCodec.ts:1-21, insta360CameraDelete.ts:9-23.
function wireVarint(value:number){
  const out:number[]=[];let next=value>>>0;
  while(next>0x7f){out.push((next&0x7f)|0x80);next>>>=7}
  out.push(next&0x7f);return Buffer.from(out);
}
export function deleteFilesRequest(paths:readonly string[],requestId=600,sequence=0x50){
  if(!paths.length||paths.length>50)throw Error('invalid-delete-batch');
  const parts:Buffer[]=[];
  for(const p of paths){
    if(typeof p!=='string'||!/^\/(storage_internal|DCIM|sdcard)\//.test(p)||p.includes('\\')||/[\x00-\x1f]/.test(p)||
      p.slice(1).split('/').some(seg=>!seg||seg==='.'||seg==='..'))throw Error('invalid-delete-path');
    const bytes=Buffer.from(p,'utf8');
    parts.push(Buffer.from([0x0a]),wireVarint(bytes.length),bytes);
  }
  const body=Buffer.concat(parts),header=Buffer.alloc(13);
  header.writeUInt32LE(body.length+9);header.writeUInt16LE(12,4);header[6]=2;
  header.writeUInt16LE(requestId,7);header.writeUInt32LE(0x8000,9);
  return packet(4,sequence,Buffer.concat([header,body]));
}
export function listPage(page:number,requestId=8+page,sequence=0x2c+page) {
  const offset=page*50;
  const offsetField=offset===0?[]:[16,...(offset<128?[offset]:[(offset&127)|128,offset>>>7])];
  const body=Buffer.from([8,2,...offsetField,24,50,32,2]);
  const header=Buffer.alloc(13);
  header.writeUInt32LE(body.length+9); header.writeUInt16LE(13,4); header[6]=2;
  header.writeUInt16LE(requestId,7); header.writeUInt32LE(0x8000,9);
  return packet(4,sequence,Buffer.concat([header,body]));
}

// Decode whole length-delimited paths (never a prefix ending in .mp4).
// Each list record is one URI, either direct or inside a file record.
function strings(b:Buffer):Buffer[] {
  let i=0;
  const values:Buffer[]=[];
  function integer(){
    let n=0;
    for(let shift=0;shift<49 && i<b.length;shift+=7){
      const v=b[i++]; n+=(v&127)*2**shift; if(v<128) return n;
    }
    throw Error('unsupported-page');
  }
  while(i<b.length){
    const tag=integer(); if(tag<8) throw Error('unsupported-page');
    switch(tag%8){
      case 0: integer(); break;
      case 1: i+=8; break;
      case 5: i+=4; break;
      case 2: {const n=integer(); values.push(b.subarray(i,i+n)); i+=n; break;}
      default: throw Error('unsupported-page');
    }
    if(i>b.length) throw Error('unsupported-page');
  }
  return values;
}
// Empty protobuf GetFileListResp carrying only field 2 (total_count varint, e.g. 0x10 0x32
// on page N when file count is an exact multiple of 50, or 0x10 0x00 on an empty camera).
// Reference: diamondfsd/luna-ai-cut@44e672b (MIT), insta360TcpFileList.ts:6-14.
function isEmptyCountOnlyPage(b:Buffer):boolean{
  if(b.length<2||b[0]!==0x10)return false;
  let i=1;
  for(let shift=0;shift<49&&i<b.length;shift+=7){
    if(b[i++]<128)return i===b.length;
  }
  return false;
}
export function pagePaths(body:Buffer):string[]{
  if(!body.length || (body.length===1 && body[0]===0) || isEmptyCountOnlyPage(body)) return [];
  let paths:string[];
  if(body[0]===47 && body.at(-1)===0){ // Luna AI Cut mock server
    paths=body.subarray(0,-1).toString('utf8').split('\0');
  }else{
    paths=strings(body).map(record=>{
      const fields=record[0]===47?[record]:strings(record).filter(v=>v[0]===47);
      if(fields.length!==1) throw Error('unsupported-page');
      return fields[0].toString('utf8');
    });
  }
  if(!paths.length || paths.length>50 || paths.some(p=>!/^\/(storage_internal|DCIM|sdcard)\//.test(p)||/[\x00-\x1f]/.test(p))) throw Error('unsupported-page');
  return paths;
}
