// One recovery episode per accepted gallery catalog. Cancellation invalidates late IPC results.
export function galleryReconnect({read, connected, offline, waiting, clock=globalThis}) {
  let session, timer, pending, generation=0;
  function stop(){generation++;clock.clearTimeout(timer);pending=undefined;session=undefined}
  function arm(id){stop();session=id}
  function lost(id){
    if(!session||session!==id)return;
    stop();const epoch=generation, delays=[2000,5000,15000];
    function schedule(index){
      if(index===delays.length){offline();return}
      waiting(index+1);
      pending=async()=>{
        pending=undefined;
        if(epoch!==generation)return;
        let result;
        try{result=await read(id)}catch{}
        if(epoch!==generation)return;
        if(!Array.isArray(result)&&!Array.isArray(result?.files)){schedule(index+1);return}
        arm(id);connected(result);
      };timer=clock.setTimeout(pending,delays[index]);
    }
    schedule(0);
  }
  return {arm,lost,stop,retryNow(){if(pending){clock.clearTimeout(timer);void pending()}}};
}
