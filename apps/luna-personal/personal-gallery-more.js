let stopWatching;
export function installGalleryMore(options,more,menu){
  stopWatching?.();
  const views=options.querySelector('.view-switch');
  // Older captured templates wrapped this group in a disclosure.
  if(views.hasAttribute('popover')){
    views.previousElementSibling.remove();views.removeAttribute('popover');views.classList.remove('gallery-popup');
  }
  const controls=[...options.children].filter(el=>el!==views),items=controls.filter(el=>el.matches('button'));
  const compact=matchMedia('(max-width: 950px)');
  more.disabled=false;more.ariaLabel=more.title='More';more.setAttribute('aria-haspopup','menu');
  more.popoverTargetElement=menu;menu.role='menu';menu.ariaLabel='More';menu.replaceChildren();
  options.append(more,menu);
  function layout(){
    const active=document.activeElement,restore=options.contains(active);
    for(const panel of options.querySelectorAll(':popover-open'))panel.hidePopover();
    if(compact.matches)menu.append(...controls);else more.before(...controls);
    for(const item of items){if(compact.matches)item.role='menuitem';else item.removeAttribute('role')}
    more.hidden=!compact.matches;
    if(restore)(compact.matches?more:items.find(item=>!item.disabled))?.focus();
  }
  menu.addEventListener('toggle',e=>{
    if(e.newState==='open')items.find(item=>!item.disabled)?.focus();
  });
  menu.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&!menu.querySelector(':popover-open')){
      e.preventDefault();e.stopPropagation();menu.hidePopover();more.focus();return;
    }
    const enabled=items.filter(item=>!item.disabled),i=enabled.indexOf(e.target);
    if(i<0)return; // Nested popovers keep their own keyboard behavior.
    const step={ArrowDown:1,ArrowUp:-1}[e.key];
    if(step){e.preventDefault();enabled[(i+step+enabled.length)%enabled.length].focus()}
  });
  compact.addEventListener('change',layout);stopWatching=()=>compact.removeEventListener('change',layout);
  layout();
}
