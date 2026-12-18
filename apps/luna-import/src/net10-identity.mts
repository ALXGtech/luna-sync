// Evidence must come from one bound session. Reconnects require a new gate.
export type IdentityReply = {id:string} | 'no-response' | 'external-owner' | 'unknown';
interface Session {
  identify():Promise<IdentityReply>;
  galleryAvailable():Promise<boolean>;
}

const retry = 'Retry camera connection';
// GET_OPTIONS(15) response, restricted to the requested field. Never scan
// arbitrary printable strings (firmware, SSID and filenames are not IDs).
export function optionSerial(body:Buffer):string|null {
  let i=0;
  if(body[0]===8 && body[1]===15)i=2;
  else if(body[0]===10 && body[1]===1 && body[2]===15)i=3;
  if(body[i]!==18 || body[i+1]!==body.length-i-2)return null; // GetOptionsResp.value
  i+=2;
  if(body[i]!==122 || body[i+1]!==body.length-i-2)return null; // Options.serial_number
  const serial=body.subarray(i+2).toString('latin1');
  return /^[A-Z0-9]{8,64}$/.test(serial)?serial:null;
}
function bindingError(expected:unknown,current:unknown){
  if(typeof expected!=='string'||!expected.trim()||typeof current!=='string'||!current.trim())return {status:'Camera identity unconfirmed',action:retry};
  if(expected!==current)return {status:'Different camera detected',action:'Choose camera network'};
}
export function requireCameraBinding(expected:unknown,current:unknown){
  const failure=bindingError(expected,current);if(failure)throw Error(failure.status);
}
export async function withVerifiedCamera<S extends Session>(expectedId:string, session:S, resume:(verified:S)=>Promise<void>) {
  const reply = await session.identify().catch(() => 'unknown' as const);
  if (reply === 'no-response') return {status:'Camera did not respond', action:retry};
  if (reply === 'external-owner') return {status:'Camera is in use by another app', action:'Close the other camera session, then try again.'};
  const failure=bindingError(expectedId,reply==='unknown'?null:reply?.id);if(failure)return failure;
  if (!await session.galleryAvailable().catch(() => false)) return {status:'Camera gallery unavailable', action:retry};
  await resume(session);
  return {status:'Ready', action:null};
}
