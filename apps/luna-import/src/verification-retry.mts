// PERSONAL-SAVE: AI Cut 44e672b (MIT), resumableDownloadService.ts:136-145
// rechecks a complete partial against a trusted digest. Camera originals need
// a fresh bound session and independent source read. This only admits a claim.
export function verificationRetry(job:Record<string,unknown>){
  const denied=/^bad-full-response phase=verification status=401 expected=(\d+) length=(?:\d+|missing|invalid) encoding=(?:identity|non-identity)$/.exec(String(job.reason));
  return job.state==='Indeterminate'&&job.role==='archive'&&job.intent==='New'&&job.saveLrv===0&&
    /^VID_.*\.mp4$/i.test(String(job.name))&&typeof job.cameraSerial==='string'&&!!job.cameraSerial.trim()&&
    !!denied&&Number(denied[1])===job.sourceBytes&&Number(job.sourceBytes)>0;
}
