import {latestThumbnailReady} from './src/lib/thumbnailReady.ts';

// Only use the cache path published for this verified proxy. This lookup has no IPC.
function localUrl(path){
  if(typeof path!=='string')return null;
  if(/^file:\/\//i.test(path))return path;
  if(!/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(path))return null;
  const url=new URL('file:///');url.pathname=path.replaceAll('\\','/').replaceAll('%','%25');return url.href;
}
function verifiedProxyUrl(file){
  if(file.verifiedPreviewPair!==true)return null;
  try{
    const proxy=new URL(file.previewUrl),original=new URL(file.sourceUrl||file.url);
    if(!/^https?:$/.test(proxy.protocol)||!/^https?:$/.test(original.protocol)||proxy.origin!==original.origin||proxy.href===original.href||!/\.lrv$/i.test(proxy.searchParams.get('path')||proxy.pathname))return null;
    return proxy.href;
  }catch{return null}
}
export function scrubSource(file,local){
  if(local)return file instanceof File?URL.createObjectURL(file):localUrl(file.localPath||file.sourceUrl);
  const proxyHref=verifiedProxyUrl(file);
  return proxyHref?localUrl(latestThumbnailReady(proxyHref)?.cacheFilePath):null;
}
function canRemoteScrub(file){
  return Boolean(verifiedProxyUrl(file)&&typeof window.personal?.openScrubPreview==='function');
}

let active;
export function bindScrub(scene,file,local,signal,setDuration){
  scene.addEventListener('pointermove',e=>{
    if(signal.aborted||e.buttons||e.pointerType==='touch'||!scene.closest('.personal-timeline'))return;
    const rect=scene.getBoundingClientRect();
    if(!rect.width)return;
    const fraction=Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width));
    if(active?.scene!==scene){
      active?.stop();
      const directSrc=scrubSource(file,local);
      if(!directSrc&&(local||!canRemoteScrub(file)||document.querySelector('dialog[open]')))return;
      const life=new AbortController(),on=(target,type,fn,opts)=>target.addEventListener(type,fn,{...opts,signal:life.signal});
      const article=scene.closest('article');
      let wanted=fraction,stopped=false,timer=null,video=null,remoteSource=null;
      function seek(){
        if(!video||!Number.isFinite(video.duration)||video.seeking)return;
        const time=wanted*Math.max(0,video.duration-.001);
        if(Math.abs(video.currentTime-time)>.001)video.currentTime=time;
      }
      function releaseRemote(){
        if(!remoteSource)return;
        const toRelease=remoteSource;
        remoteSource=null;
        Promise.resolve(window.personal?.releasePreview?.(toRelease)).catch(()=>{});
      }
      function stop(){
        if(stopped)return;
        stopped=true;
        if(timer!==null){clearTimeout(timer);timer=null}
        life.abort();
        observer.disconnect();
        if(video){video.removeAttribute('src');video.load();video.remove();video=null}
        if(directSrc?.startsWith('blob:'))URL.revokeObjectURL(directSrc);
        releaseRemote();
        scene.classList.remove('scrubbing');
        if(active?.scene===scene)active=null;
      }
      function mountVideo(src){
        video=document.createElement('video');video.muted=true;video.preload='metadata';video.hidden=true;
        on(video,'error',stop);
        on(video,'loadedmetadata',()=>{if(stopped)return;setDuration(video.duration);seek()});
        on(video,'loadeddata',()=>{if(!stopped&&video)video.hidden=false});
        on(video,'seeked',seek);
        scene.append(video);video.src=src;
      }
      const observer=new MutationObserver(()=>{if(!scene.isConnected||!scene.closest('.personal-timeline')||scene.closest('[hidden]')||document.querySelector('dialog[open]'))stop()});
      if(article)observer.observe(article,{attributes:true,attributeFilter:['class','hidden'],subtree:true,childList:true});
      on(scene,'pointerleave',stop);on(scene,'pointerdown',stop);on(window,'blur',stop);on(signal,'abort',stop);
      if(article)on(article,'scroll',stop,{passive:true});
      on(document,'pointermove',event=>{if(!scene.contains(event.target)||document.querySelector('dialog[open]'))stop()});
      active={scene,stop,move:value=>{wanted=value;seek()}};
      scene.classList.add('scrubbing');
      if(directSrc){
        mountVideo(directSrc);
      }else{
        timer=setTimeout(async()=>{
          timer=null;
          if(stopped||signal.aborted||!scene.isConnected||document.querySelector('dialog[open]')){stop();return}
          try{
            const opened=await window.personal.openScrubPreview(file.id);
            const source=typeof opened?.source==='string'?opened.source:'';
            if(!/^luna-preview:\/\/media\/[^/]+$/.test(source)){
              if(source)Promise.resolve(window.personal?.releasePreview?.(source)).catch(()=>{});
              stop();
              return;
            }
            if(stopped||signal.aborted||!scene.isConnected||document.querySelector('dialog[open]')){
              Promise.resolve(window.personal?.releasePreview?.(source)).catch(()=>{});
              stop();
              return;
            }
            remoteSource=source;
            mountVideo(remoteSource);
          }catch{
            stop();
          }
        },220);
      }
    }
    scene.style.setProperty('--scrub-x',fraction*100+'%');active.move(fraction);
  });
}
