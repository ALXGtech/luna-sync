// Unknown catalog identities are confined to this row's lifetime.
const memory=new WeakMap();
function favorite(file,local){
  const path=local&&(file.localPath||file.downloadFilePath);
  const stamp=path&&file.favoriteFileStamp;
  const p=file.favoriteSource;
  const scoped=p&&(local?stamp:p.source===file.href)&&[p.serial,p.media,p.version].every(v=>typeof v==='string'&&v.trim())&&typeof p.source==='string'&&p.source.startsWith('/')&&/^[a-f0-9]{64}$/.test(p.sha256);
  const identity=scoped?['original',p.serial,p.media,p.source,p.version,p.sha256]:stamp?['local',path,stamp]:null;
  // Existing D02 address bookmark protects whatever occupies a catalog address.
  // It is never copied into, or read as, a physical original/copy mark.
  const addressBookmark=!local&&!identity&&file.href&&file.sourceUrl;
  const key=identity?'personal.favorite.v2:'+JSON.stringify(identity):addressBookmark&&'personal.favorite.v1:'+JSON.stringify(['camera',file.sourceUrl,file.id]);
  const read=()=>{
    if(!key)return memory.get(file)===true;
    try{return localStorage.getItem(key)==='1'}catch{return false}
  };
  return {read,addressBookmark,toggle(){const next=!read();
    if(key)try{if(next)localStorage.setItem(key,'1');else localStorage.removeItem(key)}catch{return false}
    else memory.set(file,next);return true;
  }};
}
export function bindHeart(button,file,local){
  const state=favorite(file,local);
  const paint=()=>{const on=state.read();button.classList.toggle('on',on);button.setAttribute('aria-pressed',String(on));button.textContent=on?'♥':'♡'};
  button.ariaLabel=button.title='Favorite '+file.name;
  if(state.addressBookmark)button.ariaDescription=button.title='Protect this catalog address. Camera identity unconfirmed.';
  paint();button.onclick=()=>{if(!state.toggle()){const el=document.querySelector('#status > span')??document.querySelector('#status');if(el)el.textContent='Could not save favorite.'}paint()};return paint;
}
const pickUncheckedSvg='<svg class="pick-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="3.5" width="17" height="17" rx="4.5"></rect></svg>';
const pickCheckedSvg='<svg class="pick-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg>';
export function bindViewerMarks(dlg,file,origin,local){
  const actions=dlg.querySelector('.clip-actions'),pick=actions.querySelector('.preview-pick'),heart=actions.querySelector('.heart');
  const row=origin.closest('[data-clip]');
  const owner=row?row.querySelector('.pick'):origin.parentElement.querySelector('input[type=checkbox]');
  const paint=()=>{const on=owner?.checked??((owner?.getAttribute('aria-checked')??owner?.getAttribute('aria-pressed'))==='true');pick.innerHTML=on?pickCheckedSvg:pickUncheckedSvg;pick.setAttribute('aria-pressed',String(on))};
  pick.disabled=!owner;pick.ariaLabel=pick.title='Select '+file.name;paint();pick.onclick=()=>{owner.click();paint()};
  const paintHeart=bindHeart(heart,file,local);
  const rowHeart=row?.querySelector('.heart');
  if(rowHeart)heart.onclick=()=>{rowHeart.click();paintHeart()};
  heart.setAttribute('aria-keyshortcuts','H');pick.setAttribute('aria-keyshortcuts','S');
}
