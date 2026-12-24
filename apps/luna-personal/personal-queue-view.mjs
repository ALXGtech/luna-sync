// Q01: diamondfsd/luna-ai-cut@44e672b, MIT, DownloadProgressModal.tsx:25-30,45-51.
// Personal shows decimal units throughout and measures adjacent live samples only.
export const staleMs=5000;
const valid=n=>Number.isSafeInteger(n)&&n>=0;
const number=n=>n>0&&n<0.01?'<0.01':String(Number(n.toFixed(2)));
const size=n=>n>=1e9?number(n/1e9)+' GB':number(n/1e6)+' MB';
const missingReasonRe=/no longer on the camera|Source missing|Media not found on camera \(HTTP 404\)|selection missing from catalog|Target no longer available/i;
const activeStates=new Set(['Transferring','Verifying','Claimed','Restoring','Pausing']);

export function formatByteSpan(bytes){
  if(!valid(bytes))return 'Size unknown';
  return bytes>=1e6?`${size(bytes)} (${bytes} bytes)`:`${bytes} bytes`;
}

export function formatRemainingTime(seconds){
  const total=Math.max(0,Math.ceil(seconds));
  const h=Math.floor(total/3600);
  const m=Math.floor((total%3600)/60);
  const s=total%60;
  if(h>0)return `${h}h ${String(m).padStart(2,'0')}m ${String(s).padStart(2,'0')}s`;
  if(m>0)return `${m}m ${String(s).padStart(2,'0')}s`;
  return `${s}s`;
}

export function isOriginalMissingOnCamera(j,context){
  if(!j||j.state==='Verified')return false;
  if(missingReasonRe.test(String(j.reason??'')))return true;
  return Boolean(context?.cameraAvailable&&context.cameraNames&&!context.cameraNames.has(j.name));
}

export function activeBatchProgress(jobs,batchIds,queuedResumes){
  let activeCount=0,queuedCount=0;
  for(const [id,j] of jobs){
    if(activeStates.has(j.state)){activeCount++;batchIds.add(id)}
    else if(j.state==='Queued'||queuedResumes?.has(id)){queuedCount++;batchIds.add(id)}
  }
  if(activeCount===0&&queuedCount===0){batchIds.clear();return null}
  for(const id of [...batchIds]){
    const j=jobs.get(id);
    if(!j||(!activeStates.has(j.state)&&j.state!=='Queued'&&j.state!=='Verified'&&!queuedResumes?.has(id)))batchIds.delete(id);
  }
  const total=batchIds.size;
  if(!total)return null;
  let done=0;
  for(const id of batchIds)if(jobs.get(id)?.state==='Verified')done++;
  return {current:Math.min(total,done+1),total,active:activeCount>0};
}

export function progressJob(previous,event,now){
  const changed=previous?.state!==event.state;
  const row={...previous,...(changed?{reason:null,actions:[]}:{}),...event,sampled:null,rate:null};
  if(event.state==='Transferring'&&typeof event.canPause==='boolean')row.actions=event.canPause?['pause-transfer']:[];
  if(event.state==='Transferring'&&valid(event.bytes)){
    row.sampled=now;
    const dt=now-previous?.sampled;
    if(!changed&&previous.sampled!=null&&dt>0&&dt<staleMs&&event.bytes>previous.bytes)
      row.rate=(event.bytes-previous.bytes)*1000/dt;
  }
  return row;
}

export function failure(reason){
  if(!reason)return '';
  if(/phase=verification status=401\b/.test(reason))return 'Verification stopped: camera denied the second read (401). Reconnect the camera, then select this file in Camera Gallery and choose Save to PC/NAS.';
  if(/media-access-denied-(401|403)\b/.test(reason))return `Camera denied access (${reason.match(/media-access-denied-(401|403)/)[1]}). Reconnect the camera and check media access.`;
  if(/copy-mismatch|final digest mismatch/.test(reason))return 'Verification failed: the saved copy did not match the transfer.';
  if(/source-changed|Source changed during verification/.test(reason))return 'The source file changed. The copy could not be verified.';
  if(/^(Final verification failed|Verification failed|Camera receipt mismatch)$/i.test(reason))return 'The saved file could not be verified.';
  if(/^aborted$/i.test(reason)||/AbortError|operation was aborted/i.test(reason))return 'Transfer aborted (camera disconnected or app closed before completion)';
  if(/session-closed|ECONNRESET|EPIPE|socket hang up/i.test(reason))return 'Camera connection lost during transfer';
  if(/catalog-timeout|ETIMEDOUT|^timeout$/i.test(reason))return 'Camera did not respond in time (check camera power and Wi-Fi)';
  if(/Media not found on camera \(HTTP 404\)|selection missing from catalog|Target no longer available/i.test(reason))return 'Original file is no longer on the camera';
  if(/^Source missing$/i.test(reason))return 'Source missing: original file is no longer on the camera';
  if(/Expected one camera network interface|missing-interface|invalid-interface|Camera adapter unavailable|Camera catalog unavailable/i.test(reason))return 'Camera Wi-Fi is not connected';
  if(/^Camera did not respond$/i.test(reason))return 'Camera did not respond (connection lost or camera powered off)';
  if(/Pinned camera source changed/i.test(reason))return 'Camera file changed before download completed';
  if(/bad-full-response|bad-range|bad-length/i.test(reason))return 'Incomplete response from camera (connection interrupted)';
  if(/Archive destination lost|^ENOENT\b|^unknown$/i.test(reason))return 'PC/NAS destination folder is unavailable';
  if(/EACCES|EPERM|EBUSY/i.test(reason))return 'Destination file or folder is locked or inaccessible';
  return reason.replace(/(\d+) bytes\b/g,(_,n)=>size(Number(n)));
}

export function details(j,now=performance.now(),context){
  const parts=[j.state,j.root??j.role];
  if(valid(j.bytes))parts.push(size(j.bytes)+(valid(j.total)?' / '+size(j.total):''));
  else if(valid(j.total))parts.push(size(j.total));
  if(j.state==='Transferring'&&valid(j.bytes)&&j.total>0&&j.bytes<=j.total)
    parts.push(Math.floor(100*j.bytes/j.total)+'%');
  if(j.state==='Transferring'&&j.rate>0&&now-j.sampled<staleMs){
    parts.push(number(j.rate/1e6)+' MB/s');
    if(valid(j.total)&&j.total>=j.bytes)parts.push(`${formatRemainingTime((j.total-j.bytes)/j.rate)} remaining`);
  }
  const reasonText=failure(j.reason);
  const missingOnCamera=isOriginalMissingOnCamera(j,context);
  if(reasonText){
    parts.push(missingOnCamera&&missingReasonRe.test(reasonText)?`${reasonText} - remove this download`:reasonText);
  }
  if(j.state==='Verified'&&j.filePresent===false){
    parts.push('Downloaded file no longer found');
  }else if(j.state!=='Verified'){
    if(context?.retryFailedReason){
      parts.push(`Could not retry (${context.retryFailedReason}) - remove this download`);
    }else if(missingOnCamera&&!missingReasonRe.test(reasonText)){
      parts.push('Original no longer on camera - remove this download');
    }else if(context?.cameraAvailable===false&&!context?.activeTransfer&&['Blocked','Indeterminate','Queued','Transfer paused'].includes(j.state)){
      if(!/camera/i.test(reasonText))parts.push('Camera offline');
    }
  }
  if(context?.queuedResume)parts.push('Queued to resume next');
  if(context?.removing)parts.push('Removing...');
  return parts.filter(Boolean).join(' | ');
}

export function eligible(jobs,action,scope=jobs.keys()){
  const ids=[...scope];
  if(action==='recheck-space'){
    const row=jobs.get(ids[0]);
    return ids.length===1&&row?.role==='archive'&&['Blocked','Indeterminate'].includes(row.state)&&
      /^Not enough space(?:: Free [1-9]\d* bytes more)?$/.test(row.reason)&&row.actions?.includes(action)?ids:[];
  }
  if(!['pause','resume','run','pause-transfer','resume-transfer','start-over','retry'].includes(action)||(!['pause','resume'].includes(action)&&ids.length!==1))return [];
  return ids.filter(id=>{const row=jobs.get(id);return row&&row.state!=='Verifying'&&Array.isArray(row.actions)&&row.actions.includes(action)});
}

export function spaceMessage(result){
  const {remainingBytes,freeBytes,deficitBytes,ready}=result??{};
  if(![remainingBytes,freeBytes,deficitBytes].every(valid)||deficitBytes!==Math.max(0,remainingBytes-freeBytes)||ready!==(deficitBytes===0))throw Error('Could not confirm available space.');
  return `${ready?'Enough space':`Free ${deficitBytes} bytes more`}. ${remainingBytes} bytes remaining, ${freeBytes} bytes free.`;
}
