import {latestThumbnailReady} from './src/lib/thumbnailReady.ts';

// Only use the cache path published for this verified proxy. This lookup has no IPC.
function localUrl(path){
  if(typeof path!=='string')return null;
  if(/^file:\/\//i.test(path))return path;
  if(!/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(path))return null;
  const url=new URL('file:///');url.pathname=path.replaceAll('\\','/').replaceAll('%','%25');return url.href;
}
export function scrubSource(file,local){
  if(local)return file instanceof File?URL.createObjectURL(file):localUrl(file.localPath||file.sourceUrl);
  if(file.verifiedPreviewPair!==true)return null;
  try{
    const proxy=new URL(file.previewUrl),original=new URL(file.sourceUrl);
    if(!/^https?:$/.test(proxy.protocol)||proxy.origin!==original.origin||proxy.href===original.href||!/\.lrv$/i.test(proxy.searchParams.get('path')||proxy.pathname))return null;
    return localUrl(latestThumbnailReady(proxy.href)?.cacheFilePath);
  }catch{return null}
}

let active;
export function bindScrub(scene,file,local,signal,setDuration){
  scene.addEventListener('pointermove',e=>{
    if(signal.aborted||e.buttons||e.pointerType==='touch'||!scene.closest('.personal-timeline'))return;
    const rect=scene.getBoundingClientRect(),fraction=Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width));
    if(active?.scene!==scene){
      active?.stop();const src=scrubSource(file,local);if(!src)return;
      const video=document.createElement('video');video.muted=true;video.preload='metadata';video.hidden=true;
      const life=new AbortController(),on=(target,type,fn)=>target.addEventListener(type,fn,{signal:life.signal});
      let wanted=fraction;
      function seek(){
        if(!Number.isFinite(video.duration)||video.seeking)return;
        const time=wanted*Math.max(0,video.duration-.001);
        if(Math.abs(video.currentTime-time)>.001)video.currentTime=time;
      }
      function stop(){life.abort();observer.disconnect();video.removeAttribute('src');video.load();video.remove();if(src.startsWith('blob:'))URL.revokeObjectURL(src);scene.classList.remove('scrubbing');active=null}
      const observer=new MutationObserver(()=>{if(!scene.isConnected||!scene.closest('.personal-timeline')||scene.closest('[hidden]'))stop()});
      observer.observe(scene.closest('article'),{attributes:true,attributeFilter:['class','hidden'],subtree:true,childList:true});
      on(scene,'pointerleave',stop);on(scene,'pointerdown',stop);on(window,'blur',stop);on(signal,'abort',stop);on(video,'error',stop);
      on(document,'pointermove',event=>{if(!scene.contains(event.target))stop()});
      on(video,'loadedmetadata',()=>{setDuration(video.duration);seek()});
      on(video,'loadeddata',()=>{video.hidden=false});on(video,'seeked',seek);
      active={scene,stop,move:value=>{wanted=value;seek()}};
      scene.append(video);scene.classList.add('scrubbing');video.src=src;
    }
    scene.style.setProperty('--scrub-x',fraction*100+'%');active.move(fraction);
  });
}
