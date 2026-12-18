import {bindTransport,formatPlayerTime} from './personal-design.js';
import {previewFailure} from './personal-preview-failure.js';
import {formatSize,validBytes} from './personal-gallery-size.js';

const playIconSvg='<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M7 5l12 7-12 7z"/></svg>';

export async function showVideo(dlg,file,paired,resolve,alive,signal,callbacks={}){
  const view=dlg.querySelector('.view'),pane=dlg.querySelector('.metadata-pane');
  const notice=document.createElement('span'),detail=pane.querySelector('p');
  const fields=document.createElement('dl'),heading=document.createElement('h4');heading.textContent='File';detail.before(heading,fields);
  const bytes=validBytes(file.bytes)?file.bytes:file.size;
  for(const [key,value] of [['Name',file.name],['Format','MP4'],['Size',validBytes(bytes)?formatSize(bytes):'Unavailable']]){
    if(value===null)continue;const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=key;dd.textContent=value;if(key==='Size')dd.className='file-size-dd';fields.append(dt,dd);
  }
  notice.setAttribute('role','status');notice.className='video-status';
  view.classList.add('video-surface');view.append(notice);
  const status=(text,retryable=false)=>{
    notice.replaceChildren();
    if(text)notice.append(text);
    notice.style.pointerEvents=retryable?'auto':'';
    if(retryable){
      const retry=document.createElement('button');retry.type='button';retry.textContent='Retry';retry.style.marginLeft='8px';
      retry.onclick=()=>{if(alive()&&!suspended){view.focus({preventScroll:true});void load(quality)}};
      notice.append(' ',retry);
    }
    notice.hidden=!text;
  };status(paired?'Preparing preview':'Buffering Original');
  const seek=dlg.querySelector('#seek'),play=dlg.querySelector('#play'),clock=dlg.querySelector('#clock');
  const stripe=document.createElement('div');stripe.className='buffer-track';stripe.ariaHidden='true';seek.after(stripe);
  function resetTransport(){
    seek.max=1;seek.value=0;seek.disabled=true;seek.oninput=null;
    play.disabled=true;play.onclick=null;play.innerHTML=playIconSvg;play.ariaLabel=play.title='Play';
    clock.textContent='00:00 / --:--';stripe.style.setProperty('--buffer-left','0%');stripe.style.setProperty('--buffer-end','0%');
  }
  resetTransport();
  let quality='original',revision=0,media,selector,release,previous,proxy;
  function dispose(){
    if(media){
      media.onloadedmetadata=media.ontimeupdate=media.onpause=media.onplay=null;
      media.pause();media.removeAttribute('src');media.load();media.remove();media=null;
    }
    release?.();release=null;
  }
  const remember=()=>{if(media&&Number.isFinite(media.currentTime)&&(media.readyState>=1||media.currentTime>0))previous={time:media.currentTime,rate:media.playbackRate,paused:media.paused}};
  let suspended=false;
  callbacks.suspend=()=>{suspended=true;remember();++revision;dispose();resetTransport();status('')};
  callbacks.retry=()=>{suspended=false;return load(quality)};
  (signal??dlg).addEventListener(signal?'abort':'close',()=>{++revision;dispose()},{once:true});
  if(paired){
    try{quality=(await window.luna.getSettings()).cameraPreviewQuality==='original'?'original':'proxy'}catch(e){if(alive())status('Cannot read preview settings');return}
    if(!alive())return;
    selector=document.createElement('select');selector.ariaLabel='Preview quality';for(const q of ['proxy','original'])selector.add(new Option(q==='proxy'?'Proxy':'Original',q));selector.value=quality;detail.before(selector);
    function choose(next){
       if(suspended||!alive()||next===quality)return;
      selector.value=next;void load(next);
      const rev=revision;window.luna.saveSettings({cameraPreviewQuality:next}).catch(()=>{if(alive()&&rev===revision)detail.textContent='Could not remember preview quality'});
    }
    selector.onchange=()=>choose(selector.value);
    proxy=document.createElement('button');proxy.type='button';proxy.className='proxy-action';proxy.textContent='Proxy';
    view.append(proxy);proxy.onclick=()=>choose('proxy');
    // The player normally redirects Tab to the viewport and consumes Space for playback.
    view.addEventListener('keydown',e=>{
      if(!proxy.hidden&&e.key==='Tab'){e.preventDefault();e.stopPropagation();(document.activeElement===proxy?view:proxy).focus()}
      if(e.target===proxy&&e.code==='Space')e.stopPropagation();
    });
  }
  async function load(next){
    if(suspended)return;
    const rev=++revision,active=()=>alive()&&rev===revision;
    if(media&&media.readyState>=1)previous={time:media.currentTime,rate:media.playbackRate,paused:media.paused};
    dispose();
    resetTransport();quality=next;if(proxy)proxy.hidden=next!=='original';detail.textContent='';status(next==='proxy'?'Preparing Proxy':'Buffering Original');
    try{
      const result=await resolve(next);if(!active()){result.release?.();return}
      release=result.release;
      const video=media=document.createElement('video');let decoded=false,failed=false;
      const on=(event,fn)=>video.addEventListener(event,()=>{if(active()&&!failed)fn()});
      const usable=()=>{if(video.seeking||video.readyState<2)return;decoded=true;video.style.visibility='';callbacks.ready?.();
        status(video.paused||video.readyState>=3?'':'Buffering...');
        const name=result.fileName||result.name||result.cachedPath?.split(/[\\/]/).pop()||file.name;
        detail.textContent=`${next==='proxy'?'Proxy':'Original'}: ${name} | ${video.videoWidth} x ${video.videoHeight} | ${formatPlayerTime(video.duration)}`};
      on('loadedmetadata',()=>{
        if(previous){
          video.defaultPlaybackRate=video.playbackRate=previous.rate;
          if(previous.time>0)video.currentTime=Number.isFinite(video.duration)?Math.min(previous.time,video.duration):previous.time;
        }
        if(!previous?.paused)video.play().catch(()=>{});
      });
      for(const e of ['loadeddata','canplay','playing','seeked'])on(e,usable);
      for(const e of ['waiting','stalled','seeking'])on(e,()=>{if(decoded&&(!video.paused||video.seeking)&&video.readyState<3)status('Buffering...')});
      on('pause',()=>{if(decoded)status('')});on('error',async()=>{const code=video.error?.code;failed=true;remember();const done=release;release=null;dispose();resetTransport();const reason=await done?.();if(active()){callbacks.ready?.();detail.textContent=file.name;status(previewFailure(reason,code),true)}});
      const paintBuffer=()=>{
        const ranges=video.buffered,t=video.currentTime,d=video.duration;
        let end=t;
        for(let i=0;i<ranges.length;i++)if(ranges.start(i)<=t&&t<ranges.end(i)){end=Math.min(d,ranges.end(i));break}
        const fraction=Number.isFinite(d)&&d>0?100/d:0;
        stripe.style.setProperty('--buffer-left',`${t*fraction}%`);
        stripe.style.setProperty('--buffer-end',`${end*fraction}%`);
      };
      for(const e of ['progress','durationchange','timeupdate','seeking','seeked','canplay','emptied'])on(e,paintBuffer);
      on('loadedmetadata',()=>{seek.disabled=!Number.isFinite(video.duration)});
      video.preload='metadata';bindTransport(dlg,video);video.style.visibility='hidden';
      video.src=result.source;
    }catch(e){if(active()){dispose();resetTransport();callbacks.ready?.();status(previewFailure(e),true);detail.textContent=file.name}}
  }
  await load(quality);
}
