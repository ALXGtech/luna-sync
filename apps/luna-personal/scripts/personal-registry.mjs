import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
const meta=await readFile('.npm-cache/ffprobe-metadata.json'), tar=await readFile('.npm-cache/ffprobe-static-3.1.0.tgz');
const sri='sha512-'+createHash('sha512').update(tar).digest('base64');
if(!((await readFile('pnpm-lock.yaml','utf8')).includes(`ffprobe-static@3.1.0:\n    resolution: {integrity: ${sri}}`) || (await readFile('pnpm-lock.yaml','utf8')).replaceAll('\r','').includes(`ffprobe-static@3.1.0:\n    resolution: {integrity: ${sri}}`)) || JSON.parse(meta).versions['3.1.0'].dist.integrity!==sri) throw Error('SRI mismatch');
const server=createServer((req,res)=>{
  const data=req.url==='/ffprobe-static'?meta:req.url==='/ffprobe-static/-/ffprobe-static-3.1.0.tgz'?tar:null;
  console.log(req.method,req.url,data?.length??0); if(!data||req.method!=='GET'){res.writeHead(404).end();return;} res.writeHead(200,{'Content-Length':data.length,'Content-Type':data===meta?'application/json':'application/octet-stream'});res.end(data);
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
try{const proc=spawn(process.execPath,['.npm-cache/_npx/e06aaa83a075c17a/node_modules/pnpm/bin/pnpm.cjs','install','--prefer-offline','--frozen-lockfile','--store-dir','.pnpm-store',`--registry=http://127.0.0.1:${server.address().port}/`,'--config.fetch-retries=0'],{stdio:'inherit',env:{...process.env,NO_PROXY:'127.0.0.1,localhost'}});process.exitCode=await new Promise(r=>proc.once('exit',code=>r(code??1)));}finally{server.close();}
