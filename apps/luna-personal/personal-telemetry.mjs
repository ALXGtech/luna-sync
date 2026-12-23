// Host time measures sample age only. Device time is never extrapolated.
export const freshnessMs=30_000;
const CRITICAL_FREE_BYTES=4*1e9;
const STORAGE_STATUS_LABELS={
  'invalid-format':'SD format',
  'write-protected':'SD locked',
  error:'SD error',
};
export function formatStorageGb(bytes) {
  if(typeof bytes!=='number'||!Number.isFinite(bytes)||bytes<0)return null;
  const gb=bytes/1e9;
  return gb>=100?String(Math.round(gb)):gb.toFixed(1);
}
function paintStorageSlot(el,slot,kind,activeLocation,stale) {
  if(!el)return false;
  if(!slot){el.hidden=true;return false;}
  const bar=el.querySelector('.storage-bar');
  const textEl=el.querySelector(kind==='internal'?'.storage-text':'.storage-sd-text');
  const label=kind==='sd'?'SD card':'Internal storage';
  el.dataset.active=(slot.active===true||activeLocation===kind)?'true':'false';
  if(slot.state==='no-card'){
    el.hidden=false;
    el.dataset.tone=stale?'stale':'none';
    if(bar)bar.hidden=true;
    if(textEl)textEl.textContent='no SD';
    el.title='SD card: no card inserted';
    return true;
  }
  if(slot.state==='invalid-format'||slot.state==='write-protected'||slot.state==='error'){
    el.hidden=false;
    el.dataset.tone=stale?'stale':'warn';
    if(bar)bar.hidden=true;
    if(textEl)textEl.textContent=kind==='sd'?STORAGE_STATUS_LABELS[slot.state]:'Storage error';
    el.title=`${label}: ${slot.state}`;
    return true;
  }
  const freeGb=formatStorageGb(slot.freeBytes);
  const totalGb=formatStorageGb(slot.totalBytes);
  if(freeGb!==null&&totalGb!==null&&slot.totalBytes>0){
    const usedPct=Math.max(0,Math.min(100,(1-slot.freeBytes/slot.totalBytes)*100));
    const tone=stale?'stale':(usedPct>92||slot.freeBytes<CRITICAL_FREE_BYTES||slot.state==='full')?'critical':usedPct>=80?'warn':'normal';
    el.hidden=false;
    el.dataset.tone=tone;
    if(bar){bar.hidden=false;bar.style.setProperty('--used',`${stale?0:Math.round(usedPct)}%`);}
    if(textEl)textEl.textContent=`${stale?'Stale ':''}${freeGb} / ${totalGb} GB`;
    el.title=`${label}: ${stale?'stale ':''}${freeGb} GB free of ${totalGb} GB`;
    return true;
  }
  if(slot.state==='full'){
    el.hidden=false;
    el.dataset.tone=stale?'stale':'critical';
    if(bar){bar.hidden=false;bar.style.setProperty('--used','100%');}
    if(textEl)textEl.textContent=stale?'Stale full':kind==='sd'?'SD full':'Full';
    el.title=`${label}: full`;
    return true;
  }
  el.hidden=true;
  return false;
}
export function renderTelemetry(strip,sample,connected,now=Date.now()) {
  const age=now-sample?.observedAt;
  const stale=!connected || !(age>=0 && age<freshnessMs);
  const meters=strip.querySelectorAll('.charge-meter');
  for(const [i,key] of ['camera','remote'].entries()) {
    const meter=meters[i];
    if(!meter)continue;
    const item=meter.closest('.strip-item')??meter.parentElement;
    const reading=sample?.[key], level=reading?.level;
    const valid=Number.isInteger(level)&&level>=0&&level<=100, charging=reading?.charging===true;
    const label=key==='camera'?'Camera':'Remote';
    if(!valid&&!charging){
      if(item)item.hidden=true;
      meter.textContent='';
      meter.className='charge-meter unknown';
      meter.style.setProperty('--level','0%');
      meter.title=meter.ariaLabel=`${label} battery: unavailable`;
      if(item)item.title=meter.title;
      continue;
    }
    if(item)item.hidden=false;
    const state=charging?'charging':level<=10?'critical':level<=25?'low':level===100?'full':'normal';
    const old=stale, value=valid?`${level}%`:'';
    meter.textContent=(old?'Stale ':'')+(charging?'\u26a1':'')+value;
    meter.className='charge-meter '+(old?'unknown':state);
    meter.style.setProperty('--level',`${valid&&!old?level:0}%`);
    meter.title=meter.ariaLabel=`${label} battery: ${old?'stale ':''}${value||'charging'} (${state})`;
    if(item)item.title=meter.title;
  }
  const storageWrap=strip.querySelector('.strip-storage');
  if(storageWrap){
    const storage=sample?.storage;
    if(!storage||(!storage.internal&&!storage.sd)){
      storageWrap.hidden=true;
      const intEl=storageWrap.querySelector('.storage-meter');
      const sdEl=storageWrap.querySelector('.storage-sd');
      if(intEl)intEl.hidden=true;
      if(sdEl)sdEl.hidden=true;
    }else{
      const showInt=paintStorageSlot(storageWrap.querySelector('.storage-meter'),storage.internal,'internal',storage.activeLocation,stale);
      const showSd=paintStorageSlot(storageWrap.querySelector('.storage-sd'),storage.sd,'sd',storage.activeLocation,stale);
      storageWrap.hidden=!(showInt||showSd);
    }
  }
  const time=strip.querySelector('time');
  const timeWrap=strip.querySelector('.strip-time');
  const value=sample?.deviceTime;
  const validTime=typeof value==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value);
  if(time){
    if(!validTime){
      if(timeWrap)timeWrap.hidden=true;
      time.textContent='';
      time.title='Camera time: unavailable';
    }else{
      if(timeWrap)timeWrap.hidden=false;
      time.textContent=(stale?'Stale ':'')+value;
      time.title=`Camera time: ${time.textContent}`;
    }
  }
}
