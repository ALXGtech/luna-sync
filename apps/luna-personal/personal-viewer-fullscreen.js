const sessions=new WeakMap();
const HUD_IDLE_MS=2500;

// Clip controls are replaced on navigation. The native window belongs to the dialog.
export function viewerFullscreen(dlg){
  if(sessions.has(dlg))return sessions.get(dlg);
  const api=window.luna,native=Boolean(api?.setFullScreen&&api?.onFullScreenChange);
  let full=false,pending=false,hudTimer=0;
  function clearHudTimer(){if(hudTimer){clearTimeout(hudTimer);hudTimer=0}}
  function isHudPinned(){
    const dock=dlg.querySelector('.dock'),topBar=dlg.querySelector('.fs-top-bar'),actions=dlg.querySelector('.clip-actions');
    const seek=dlg.querySelector('#seek');
    if(seek&&seek.matches(':active'))return true;
    if(dock&&(dock.matches(':hover')||(!dock.classList.contains('pointer-focus')&&dock.matches(':has(:focus-visible)'))))return true;
    if(topBar&&(topBar.matches(':hover')||topBar.matches(':has(:focus-visible)')))return true;
    if(actions&&(actions.matches(':hover')||actions.matches(':has(:focus-visible)')))return true;
    return false;
  }
  function hideHud(){
    clearHudTimer();
    if(full&&isHudPinned())return;
    dlg.classList.remove('hud-visible');
  }
  function showHud(){
    if(!full)return;
    dlg.classList.add('hud-visible');
    clearHudTimer();
    if(!isHudPinned())hudTimer=setTimeout(hideHud,HUD_IDLE_MS);
  }
  function onPointerMove(){if(full)showHud()}
  function onPointerLeave(){if(full&&!isHudPinned())hideHud()}
  function onFocusIn(e){
    if(!full)return;
    const target=e.target;
    if(target instanceof Element&&target.closest('.dock,.fs-top-bar,.clip-actions,.edge-skip'))showHud();
  }
  dlg.addEventListener('pointermove',onPointerMove);
  dlg.addEventListener('mousemove',onPointerMove);
  dlg.addEventListener('pointerleave',onPointerLeave);
  dlg.addEventListener('focusin',onFocusIn);
  function paint(){
    dlg.classList.toggle('player-full',full);
    if(!full){clearHudTimer();dlg.classList.remove('hud-visible')}
    else showHud();
    const expand=dlg.querySelector('.expand');
    if(expand){expand.ariaLabel=expand.title=full?'Exit full screen':'Full screen';expand.setAttribute('aria-pressed',String(full))}
  }
  function sync(value){full=value;paint();if(dlg.open)dlg.querySelector('.view')?.focus({preventScroll:true})}
  const browserChange=()=>sync(document.fullscreenElement===document.documentElement);
  const unsubscribe=native?api.onFullScreenChange(sync):null;
  if(!native)document.addEventListener('fullscreenchange',browserChange);
  async function toggle(){
    if(pending)return;pending=true;
    try{
      if(native)await api.setFullScreen(!full);
      else if(full)await document.exitFullscreen();else await document.documentElement.requestFullscreen();
    }catch{const b=dlg.querySelector('.expand');if(b)b.title='Full screen unavailable'}finally{pending=false}
  }
  const session={paint,toggle,showHud,hideHud,get active(){return full||pending}};
  sessions.set(dlg,session);
  dlg.addEventListener('close',()=>{
    clearHudTimer();
    dlg.removeEventListener('pointermove',onPointerMove);
    dlg.removeEventListener('mousemove',onPointerMove);
    dlg.removeEventListener('pointerleave',onPointerLeave);
    dlg.removeEventListener('focusin',onFocusIn);
    unsubscribe?.();document.removeEventListener('fullscreenchange',browserChange);
    sessions.delete(dlg);dlg.classList.remove('player-full','hud-visible');
    if(native&&(full||pending))api.setFullScreen(false).catch(()=>{});
    else if(!native&&document.fullscreenElement)document.exitFullscreen().catch(()=>{});
  },{once:true});
  return session;
}
