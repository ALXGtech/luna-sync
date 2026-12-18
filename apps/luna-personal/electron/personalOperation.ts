type Timing = { startedAt:string, routeMs:number|null, elapsedMs:number, ok:boolean }

export function cameraOperation<T,R>(route:(signal:AbortSignal)=>Promise<R>, catalog:(route:R,signal:AbortSignal)=>Promise<T>, record:(timing:Timing)=>void, now=()=>performance.now()) {
  const pending=new WeakMap<AbortSignal,Promise<T>>(), defaultSignal=new AbortController().signal
  async function run(signal:AbortSignal) {
    const start=now(), startedAt=new Date().toISOString()
    let routeMs:number|null=null, ok=false
    try {
      signal.throwIfAborted();const binding=await route(signal); routeMs=now()-start
      signal.throwIfAborted();const files=await catalog(binding,signal);signal.throwIfAborted();ok=true; return files
    } finally { record({startedAt,routeMs,elapsedMs:now()-start,ok}) }
  }
  return (signal=defaultSignal)=>{
    const existing=pending.get(signal);if(existing)return existing
    const result=run(signal).finally(()=>pending.delete(signal));pending.set(signal,result);return result
  }
}
