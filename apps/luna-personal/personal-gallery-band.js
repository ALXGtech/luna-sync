const controls='.gallery-head,.file-head,button:not(.watch),input,select,textarea,summary,a,[contenteditable=true],[draggable=true],[data-external-drag]';
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));

export function bindGalleryBand(article,grid,rows,selected,sync,lifetime,viewModel){
  const {signal}=lifetime;
  const header=article.querySelector('.gallery-head');
  let drag=null,frame=0,released=null;

  function paint(scroll=false){
    const d=drag,view=article.getBoundingClientRect();
    const top=Math.max(view.top,header.getBoundingClientRect().bottom),bottom=view.top+article.clientHeight;
    const edge=Math.min(32,(bottom-top)/2);
    const speed=d.y<top+edge?-Math.min(18,Math.ceil((top+edge-d.y)/2)):
      d.y>bottom-edge?Math.min(18,Math.ceil((d.y-bottom+edge)/2)):0;
    if(scroll)article.scrollTop+=speed;

    // Project the original content point back into client space after scrolling.
    const gridRect=grid.getBoundingClientRect();
    const x0=gridRect.left+d.offsetX,y0=gridRect.top+d.offsetY;
    const x=clamp(d.x,view.left,view.left+article.clientWidth),y=clamp(d.y,top,bottom);
    const l=Math.min(x0,x),r=Math.max(x0,x),t=Math.min(y0,y),b=Math.max(y0,y);
    const next=new Set(d.base);
    for(const {id,el} of viewModel.bandRows(t,b)){
      if(el.hidden||!el.checkVisibility({visibilityProperty:true}))continue;
      const row=el.getBoundingClientRect();
      if(row.left<r&&row.right>l&&row.top<b&&row.bottom>t)next.add(id);
    }
    if(next.size!==selected.size||[...next].some(id=>!selected.has(id))){
      selected.clear();for(const id of next)selected.add(id);sync();
    }
    const left=Math.max(view.left,l),bandTop=Math.max(top,t);
    Object.assign(d.box.style,{left:left+'px',top:bandTop+'px',width:Math.max(0,Math.min(view.right,r)-left)+'px',height:Math.max(0,Math.min(bottom,b)-bandTop)+'px'});
    if(speed&&!frame&&(speed<0?article.scrollTop>0:article.scrollTop+article.clientHeight<article.scrollHeight)){
      frame=requestAnimationFrame(()=>{frame=0;paint(true)});
    }
  }

  function finish(){
    cancelAnimationFrame(frame);frame=0;
    if(!drag)return;
    const {id,box}=drag;drag=null;box?.remove();
    if(box)released=id;
    if(article.hasPointerCapture(id))article.releasePointerCapture(id);
  }
  article.addEventListener('pointerdown',e=>{
    released=null;
    if(drag||!rows.length||e.button!==0||!e.isPrimary||e.defaultPrevented||e.target.closest(controls))return;
    const rect=grid.getBoundingClientRect();
    drag={id:e.pointerId,startX:e.clientX,startY:e.clientY,offsetX:e.clientX-rect.left,offsetY:e.clientY-rect.top,
      base:e.ctrlKey||e.shiftKey?new Set(selected):new Set()};
  },{signal});
  window.addEventListener('pointermove',e=>{
    if(drag?.id!==e.pointerId)return;
    drag.x=e.clientX;drag.y=e.clientY;
    if(!drag.box){
      if(Math.hypot(drag.x-drag.startX,drag.y-drag.startY)<6)return;
      article.setPointerCapture(e.pointerId);
      drag.box=document.createElement('div');drag.box.className='band';document.body.append(drag.box);
    }
    paint();
  },{signal});
  article.addEventListener('dragstart',e=>{if(drag)e.preventDefault()},{signal});
  window.addEventListener('pointerup',e=>{
    if(drag?.id!==e.pointerId)return;
    if(drag.box){drag.x=e.clientX;drag.y=e.clientY;paint();released=e.pointerId}
    finish();
  },{capture:true,signal});
  article.addEventListener('click',e=>{
    if(released!==null&&e.pointerId===released){released=null;e.preventDefault();e.stopImmediatePropagation();return}
    if(e.button===0&&!e.ctrlKey&&!e.shiftKey&&!e.altKey&&!e.metaKey&&(e.target===grid||e.target.matches('.row-group')&&grid.contains(e.target))){selected.clear();sync()}
  },{capture:true,signal});
  const cancel=e=>{if(drag?.id===e.pointerId)finish()};
  window.addEventListener('pointercancel',cancel,{signal});
  article.addEventListener('lostpointercapture',e=>{if(e.target===article)cancel(e)},{signal});
  window.addEventListener('blur',finish,{signal});

  // Settings and Downloads replace the article contents without calling fillRows.
  const observer=new MutationObserver(()=>{if(!article.contains(grid))lifetime.abort()});
  observer.observe(article,{childList:true});
  signal.addEventListener('abort',()=>{observer.disconnect();finish()},{once:true});
}
