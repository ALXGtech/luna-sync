// Host time measures sample age only. Device time is never extrapolated.
export const freshnessMs=30_000;
export function renderTelemetry(strip,sample,connected,now=Date.now()) {
  const age=now-sample?.observedAt;
  const stale=!connected || !(age>=0 && age<freshnessMs);
  const meters=strip.querySelectorAll('.charge-meter');
  for(const [i,key] of ['camera','remote'].entries()) {
    const reading=sample?.[key], level=reading?.level;
    const valid=Number.isInteger(level)&&level>=0&&level<=100, charging=reading?.charging===true;
    const state=charging?'charging':!valid?'unknown':level<=10?'critical':level<=25?'low':level===100?'full':'normal';
    const old=stale&&(valid||charging), value=valid?`${level}%`:'?';
    const meter=meters[i], label=key==='camera'?'Camera':'Remote';
    meter.textContent=(old?'Stale ':'')+(charging?'\u26a1':'')+value;
    meter.className='charge-meter '+(old?'unknown':state);
    meter.style.setProperty('--level',`${valid&&!old?level:0}%`);
    meter.parentElement.title=meter.title=meter.ariaLabel=`${label} battery: ${old?'stale ':''}${state==='unknown'?'unavailable':`${value} (${state})`}`;
  }
  const time=strip.querySelector('time'), value=sample?.deviceTime;
  time.textContent=typeof value==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value)?(stale?'Stale ':'')+value:'?';
  time.title=`Camera time: ${time.textContent==='?'?'unavailable':time.textContent}`;
}
