import T from './personal-templates.js';
import {bindProtectedReview} from './personal-protected-review.js';
import {bindLocalDelete,deleteShortcut} from './personal-local-delete.js';
import {thumbnailRows} from './personal-thumbnails.js';
import {galleryDuration} from './personal-gallery-duration.js';
import {rowArtwork} from './personal-gallery-row.js';
import './personal-gallery-row.css';
import {bindGalleryBand} from './personal-gallery-band.js';
import {galleryView} from './personal-gallery-view.js';
import {selectionRestore} from './personal-selection-restore.mjs';
import {installGalleryMore} from './personal-gallery-more.js';
import {formatSize,observeSizes} from './personal-gallery-size.js';
import './personal-gallery-view.css';
import {zoomOffsetAroundPoint} from './src/components/previewViewportGeometry.ts';
import './personal-player.css';
import {viewerFullscreen} from './personal-viewer-fullscreen.js';
import {videoInput} from './personal-video-input.js';
export {T};
import {galleryShootingTime} from './src/shared/galleryShootingTime.ts';
const element=html=>{const t=document.createElement('template');t.innerHTML=html;return t.content.firstElementChild};
import {bindHeart,bindViewerMarks} from './personal-viewer-marks.js';
import './personal-viewer-marks.css';
import {isOriginalMissingOnCamera} from './personal-queue-view.mjs';
let galleryEvents=new AbortController();
let thumbnails=new AbortController();
function installThumbnailSizes(view){
  const sizes={Small:110,Medium:180,Large:300},key='luna.demo.thumbnailSize';
  const group=document.createElement('div');group.className='thumb-sizes';group.setAttribute('role','group');group.setAttribute('aria-label','Thumbnail size');view.after(group);
  function apply(value){document.documentElement.style.setProperty('--thumb',sizes[value]+'px');for(const b of group.children)b.setAttribute('aria-pressed',String(b.textContent===value))}
  for(const value of Object.keys(sizes)){
    const b=document.createElement('button');b.type='button';b.textContent=value;b.title=value+' thumbnails';group.append(b);
    b.onclick=()=>{try{localStorage.setItem(key,value)}catch{}apply(value)};
  }
  let size;try{size=localStorage.getItem(key)}catch{}apply(Object.hasOwn(sizes,size)?size:'Medium');
}
export function installGallery(article,local){
  thumbnails.abort();
  galleryEvents.abort();galleryEvents=new AbortController();
  article.innerHTML=T[local?'folder':'camera'];
  article.querySelectorAll('.file-rows .card').forEach(el=>el.remove());
  const headSection=article.querySelector('.gallery-head');
  const count=article.querySelector('#count'),group=count.parentElement,menu=article.querySelector('#gallery-more');
  const more=menu.previousElementSibling;
  group.classList.add('selection-actions');group.replaceChildren(count);
  for(const [action,label] of [['all','Select all'],['clear','Clear']]){
    const b=document.createElement('button');b.type='button';b.dataset.selection=action;b.textContent=label;group.append(b);
  }
  article.querySelectorAll('button,select').forEach(b=>b.disabled=true);
  installGalleryMore(article.querySelector('.gallery-options'),more,menu);
  installThumbnailSizes(article.querySelector('.view-switch'));
  const art=article.querySelector('.camera-art-space img');if(art)art.src=new URL('./luna-camera-mark.svg',import.meta.url).href;
  const head=article.querySelector('.file-head');for(const grip of head.querySelectorAll('[tabindex]')){
    const key=['name','date','size'][Array.from(head.children).indexOf(grip.parentElement)],rows=head.parentElement;
    const pref=`luna.personal.columns.${local?'folder':'camera'}.${key}`,min={name:100,date:110,size:58}[key];
    let start,width;const resize=w=>{width=Math.max(min,Math.min(4096,Math.round(w)));rows.style.setProperty('--col-'+key,width+'px')};
    const persist=()=>{if(width!==undefined)try{localStorage.setItem(pref,String(width))}catch{}};
    try{const saved=Number(localStorage.getItem(pref));if(Number.isInteger(saved)&&saved>=min&&saved<=4096)resize(saved)}catch{}
    grip.onpointerdown=e=>{if(e.button!==0)return;start=[e.clientX,grip.parentElement.offsetWidth];grip.setPointerCapture(e.pointerId)};grip.onpointermove=e=>{if(start)resize(start[1]+e.clientX-start[0])};grip.onlostpointercapture=()=>{if(start)persist();start=null};grip.onkeydown=e=>{if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();resize(grip.parentElement.offsetWidth+(e.key==='ArrowLeft'?-8:8));persist()}};
  }
  return headSection;
}
export function galleryCard(id,f,observeThumbnail,local){
  const el=element(T.row),watch=el.querySelector('.watch'),[caption,date,size]=watch.querySelectorAll('small');
  el.dataset.clip=id;watch.title=watch.ariaLabel=f.name;caption.querySelector('span').textContent=f.name;
  const taken=galleryShootingTime(f),bytes=f.bytes??f.size;date.textContent=taken.slice(0,16)||'Unknown date';size.textContent=formatSize(bytes);
  rowArtwork(watch,size,f,local,observeThumbnail,thumbnails.signal);
  if(/\.jpe?g$/i.test(f.name)){const svg=caption.querySelector('svg');svg.setAttribute('aria-label','Photo');svg.innerHTML='<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8" cy="8" r="1"/><path d="m4 18 5-5 3 3 4-6 5 7"/>'}
  bindHeart(el.querySelector('.heart'),f,local);
  return {el,id,f,date:taken,bytes,size};
}
export function fillRows(grid,files,open,saveSelection,previous,refreshLocal,openDownload){
  galleryEvents.abort();galleryEvents=new AbortController();
  const restored=selectionRestore(files,previous,document.body.dataset.gallery==='folder');
  const selected=restored.selected;
  let cursor=null;
  let anchor=restored.anchor;
  const included=({el})=>!el.hidden&&(el.parentElement?.classList.contains('row-group')||el.checkVisibility({visibilityProperty:true}));
  function choose(id,event){
    if(event.shiftKey){
      const visible=rows.filter(included).map(row=>row.id);
      const end=visible.indexOf(id);if(end<0)return;
      let start=visible.indexOf(anchor);if(start<0){anchor=id;start=end}
      if(!event.ctrlKey)selected.clear();
      for(const item of visible.slice(Math.min(start,end),Math.max(start,end)+1))selected.add(item);
    }else{
      anchor=id;if(selected.has(id))selected.delete(id);else selected.add(id);
    }
    sync();
  }
  thumbnails.abort();thumbnails=new AbortController();const observeThumbnail=thumbnailRows(grid,thumbnails.signal);
  grid.querySelectorAll('.card').forEach(el=>el.remove());const rows=[];
  const save=grid.closest('article').querySelector('.save');let saving=false,checkSaveSelection;
  const localDrag=document.body.dataset.gallery==='folder';
  const deleteButton=grid.closest('article').querySelector('.delete-group > button');
  const cameraSelectedDelete=!localDrag&&deleteButton?deleteButton.nextElementSibling?.querySelector('.delete-clips'):null;
  const syncDelete=localDrag&&refreshLocal&&deleteButton?bindLocalDelete(deleteButton,()=>{
    const only=rows.filter(r=>selected.has(r.id)&&!r.el.hidden);
    return only.map(r=>r.f);
  },refreshLocal,true):!localDrag&&deleteButton?bindProtectedReview(deleteButton,rows,open,()=>applyKinds(),selected,openDownload,refreshLocal):()=>{};
  if(localDrag&&refreshLocal&&deleteButton)document.addEventListener('keydown',e=>{if(!document.querySelector('dialog[open],:popover-open'))deleteShortcut(e,deleteButton)},{signal:galleryEvents.signal});
  else if(cameraSelectedDelete)document.addEventListener('keydown',e=>{if(!document.querySelector('dialog[open],:popover-open'))deleteShortcut(e,cameraSelectedDelete)},{signal:galleryEvents.signal});
  const sync=()=>{checkSaveSelection?.();syncDelete();for(const row of rows){const {el,id,f}=row;const on=selected.has(id);if(row.chosen===on)continue;row.chosen=on;el.classList.toggle('chosen',on);const pick=el.querySelector('.pick');pick.textContent=on?'✓':'';pick.setAttribute('aria-pressed',String(on));pick.draggable=Boolean(localDrag&&on&&f.localPath);pick.title=pick.draggable?'Drag selected files to another app':pick.ariaLabel}if(!grid.isConnected)return;document.querySelector('#count').textContent=`${selected.size} selected`;if(save)save.disabled=saving||(saveSelection?selected.size===0:selected.size!==1)};
  grid.addEventListener('dragstart',e=>{
    if(!localDrag||!e.target.closest('.pick[draggable=true]'))return;
    e.preventDefault();const paths=rows.filter(row=>selected.has(row.id)&&row.f.localPath&&included(row)).map(({f})=>f.localPath);
    if(paths.length)window.luna.startFileDrag(paths);
  },{signal:galleryEvents.signal});
  if(save)save.onclick=async()=>{
    if(!saveSelection)return rows.find(r=>selected.has(r.id))?.el.querySelector('.watch').click();
    if(saving||!selected.size)return;
    const snapshot=[...selected],review=new AbortController(),signal=AbortSignal.any([galleryEvents.signal,review.signal]);
    const current=()=>!signal.aborted&&grid.isConnected&&snapshot.length===selected.size&&snapshot.every(id=>selected.has(id));
    checkSaveSelection=()=>{if(!current())review.abort()};saving=true;sync();
    try{await saveSelection(snapshot,current,signal)}finally{
      checkSaveSelection=undefined;saving=false;sync();
      if(snapshot.length>1&&current()&&(document.activeElement===document.body||document.activeElement===save))save.focus({preventScroll:true});
    }
  };
  for(const [id,f] of files){const row=galleryCard(id,f,observeThumbnail,localDrag),{el}=row,watch=el.querySelector('.watch');
    el.addEventListener('focusin',e=>{const control=['watch','pick','heart'].find(c=>e.target.classList.contains(c));if(control)cursor={id,control}});
    const pick=el.querySelector('.pick');pick.ariaLabel='Select '+f.name;pick.onclick=e=>choose(id,e);watch.onclick=()=>open(id,watch);rows.push(row);
  }
  // Match the reference returnCursor rule: a focused row must clear the sticky header.
  const article=grid.closest('article');document.querySelector('dialog').addEventListener('close',function restore(){if(!grid.isConnected)return;const row=rows.find(r=>r.el.contains(document.activeElement));if(!row)return;const rect=row.el.getBoundingClientRect(),bounds=article.getBoundingClientRect(),top=bounds.top+article.querySelector('.gallery-head').offsetHeight;if(rect.top<top)article.scrollTop+=rect.top-top-6;else if(rect.bottom>bounds.bottom)article.scrollTop+=rect.bottom-bounds.bottom+6},{signal:galleryEvents.signal});
  const view=galleryView(grid,rows),head=grid.querySelector('.file-head');let key='date',dir=-1;const sort=(k,d)=>{key=k;dir=d;view.sort(k,d);for(const [i,b] of [...head.querySelectorAll('button')].entries())b.textContent=['Name','Date taken','Size'][i]+(['name','date','size'][i]===key?(dir>0?' ▴':' ▾'):'')};
  const popup=article.querySelector('#gallery-sort'),sortButton=popup.previousElementSibling,[field,direction]=popup.querySelectorAll('select');
  function applySort(k,d){
    sort(k,d);field.value=k;direction.value=d>0?'asc':'desc';
    const label=field.selectedOptions[0].textContent+' '+(d>0?'\u2191':'\u2193');
    sortButton.querySelector('span').textContent=label;sortButton.title=sortButton.ariaLabel='Sort: '+label;
  }
  sortButton.disabled=field.disabled=direction.disabled=false;sortButton.popoverTargetElement=popup;
  field.onchange=direction.onchange=()=>applySort(field.value,direction.value==='asc'?1:-1);
  for(const [i,b] of [...head.querySelectorAll('button')].entries()){const k=['name','date','size'][i];b.disabled=false;b.onclick=()=>applySort(k,key===k?-dir:1)}applySort(previous?.key??key,previous?.dir??dir);
  grid.addEventListener('keydown',event=>{
    const steps={ArrowLeft:-1,ArrowUp:-1,ArrowRight:1,ArrowDown:1};
    if(!Object.hasOwn(steps,event.key)||event.defaultPrevented||event.shiftKey||event.ctrlKey||event.altKey||event.metaKey||!event.target.closest('.watch'))return;
    const visible=rows.filter(included);
    const index=visible.findIndex(({el})=>el.contains(event.target));if(index<0)return;
    event.preventDefault();const {el,id}=visible[Math.max(0,Math.min(visible.length-1,index+steps[event.key]))];
    selected.clear();selected.add(id);anchor=id;sync();el.querySelector('.watch').focus({preventScroll:true});
    el.style.scrollMarginTop=(article.querySelector('.gallery-head').offsetHeight+8)+'px';el.scrollIntoView({block:'nearest',inline:'nearest'});
  },{signal:galleryEvents.signal});
  const filters=article.querySelector('#gallery-filter'),trigger=filters.previousElementSibling;
  trigger.disabled=false;trigger.popoverTargetElement=filters;
  let favoritesOnly=Boolean(previous?.favoritesOnly);
  const favorites=filters.querySelector('.fav-filter');favorites.disabled=false;
  favorites.onclick=()=>{favoritesOnly=!favoritesOnly;applyKinds()};
  const kinds=new Set(previous?.kinds??['photo','video']);
  const dates=filters.querySelector('select[aria-label="Filter by shooting date"]');
  const days=[...new Set(rows.map(r=>r.date.slice(0,10)).filter(Boolean))].sort().reverse();
  let dateChoice=previous?.dateChoice??'';
  dates.replaceChildren(new Option('All dates',''));
  if(days.length||dateChoice==='latest')dates.add(new Option('Latest shooting day','latest'));
  for(const [title,values] of [['Months',[...new Set(days.map(day=>day.slice(0,7)))]],['Shooting days',days]]){
    const group=document.createElement('optgroup');group.label=title;
    for(const value of values)group.append(new Option(value,value));if(values.length)dates.append(group);
  }
  if(dateChoice&&![...dates.options].some(option=>option.value===dateChoice))dates.add(new Option(dateChoice,dateChoice));
  dates.value=dateChoice;dates.disabled=dates.options.length===1;
  dates.onchange=()=>{dateChoice=dates.value;applyKinds()};
  const noMatches=document.createElement('p');noMatches.className='empty-note';noMatches.textContent='No clips match these filters.';grid.after(noMatches);
  const reset=document.createElement('button');reset.type='button';reset.textContent='Reset';filters.append(reset);
  reset.onclick=()=>{favoritesOnly=false;dateChoice=dates.value='';kinds.add('photo');kinds.add('video');applyKinds();filters.querySelector('[data-kind]').focus()};
  function applyKinds(){
    for(const b of filters.querySelectorAll('[data-kind]'))b.setAttribute('aria-pressed',String(kinds.has(b.dataset.kind)));
    favorites.setAttribute('aria-pressed',String(favoritesOnly));
    const active=2-kinds.size+Number(Boolean(dateChoice))+Number(favoritesOnly);trigger.title=trigger.ariaLabel=`Gallery filters: ${active} active`;
    const prefix=dateChoice==='latest'?days[0]:dateChoice;
    for(const {el,f,date} of rows)el.hidden=!kinds.has(/\.jpe?g$/i.test(f.name)?'photo':'video')||Boolean(dateChoice&&(!prefix||!date.startsWith(prefix)))||(favoritesOnly&&el.querySelector('.heart').getAttribute('aria-pressed')!=='true');
    reset.hidden=!active;noMatches.hidden=!rows.length||rows.some(({el})=>!el.hidden);
    view.filter();
    syncDelete();
  }
  for(const b of filters.querySelectorAll('[data-kind]')){
    b.disabled=false;b.onclick=()=>{
      const kind=b.dataset.kind;if(kinds.has(kind))kinds.delete(kind);else kinds.add(kind);
      applyKinds();
    };
  }
  applyKinds();
  grid.addEventListener('click',event=>{
    syncDelete();const heart=event.target.closest('.heart');if(!favoritesOnly||!heart)return;
    const index=rows.findIndex(({el})=>el.contains(heart));applyKinds();
    if(index<0||!rows[index].el.hidden)return;
    const nearest=rows.slice(index).find(r=>!r.el.hidden)??rows.slice(0,index).reverse().find(r=>!r.el.hidden);
    const restore=()=>{if(!grid.isConnected)return;if(nearest)nearest.el.querySelector('.watch').focus();else{filters.showPopover();reset.focus()}};
    const dialog=document.querySelector('dialog[open]');if(dialog)dialog.addEventListener('close',restore,{once:true,signal:galleryEvents.signal});else restore();
  },{signal:galleryEvents.signal});
  observeSizes(rows,thumbnails.signal,window.personal?.catalogSize,()=>{if(key==='size')view.sort(key,dir)});
  for(const b of article.querySelectorAll('[data-selection]')){
    b.disabled=!rows.length;b.onclick=()=>{
      for(const row of rows){if(included(row)){const id=row.id;
        if(b.dataset.selection==='all')selected.add(id);else selected.delete(id);
      }}
      sync();
    };
  }
  bindGalleryBand(article,grid,rows,selected,sync,galleryEvents,view);
  sync();
  if(previous){
    const target=rows.find(row=>row.id===restored.cursor?.id);
    if(target&&['watch','pick','heart'].includes(restored.cursor.control))target.el.querySelector('.'+restored.cursor.control).focus({preventScroll:true});
    article.scrollTop=previous.top;
  }
  return ()=>restored.capture({selected:[...selected],anchor,cursor,top:article.scrollTop,key,dir,kinds:[...kinds],dateChoice,favoritesOnly});
}
export function queueLayout(article){
  thumbnails.abort();thumbnails=new AbortController();article.innerHTML=T.downloads;
  article.querySelector('h1').outerHTML='<div class="queue-heading"><h1 class="sr-only-heading">Downloads</h1><div class="row queue-filters"><label>Show <select id="job-filter"><option>All</option><option>Unfinished</option><option>Needs attention</option><option>Verified</option></select></label><label>Order <select id="job-order"><option>Unfinished first</option><option>Chronological</option></select></label></div><small id="queue-counts" role="status"></small></div><small class="dim">Verified at download time. Check PC/NAS Gallery for the current copy.</small>';
  article.querySelector('.width-bar')?.remove();
  article.querySelectorAll('button').forEach(b=>b.disabled=true);
  const list=article.querySelector('#job-list');list.rowsById=new Map();
  list.cachedMeta=new Map();list.cachedMetaPending=new Set();
  list.localThumb=thumbnailRows(list,thumbnails.signal,{local:true,allowFetch:true});
  list.cameraThumb=thumbnailRows(list,thumbnails.signal,{local:false,allowFetch:true});
  list.addEventListener('keydown',event=>{
    if((event.key!=='ArrowUp'&&event.key!=='ArrowDown')||event.defaultPrevented||event.shiftKey||event.ctrlKey||event.altKey||event.metaKey)return;
    const rows=[...list.querySelectorAll('.queue-line .queue-file')];
    const index=rows.indexOf(event.target.closest('.queue-file'));if(index<0)return;
    event.preventDefault();
    const target=rows[Math.max(0,Math.min(rows.length-1,index+(event.key==='ArrowUp'?-1:1)))];
    target?.focus({preventScroll:true});target?.scrollIntoView({block:'nearest',inline:'nearest'});
  });
}
const retryIcon='<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>';
export function drawJobs(article,jobs,{details,selected,toggle,targets,run,cancel,cancelReady,clearFinished,cameraAvailable,cameraByName,repaint,batchProgress,retryFailures,removingIds,pendingResumes,unqueueResume,resumeAllPaused,canStartQueued,pauseAllQueued,hasBatchTail}){
  const find=s=>article.querySelector(s),list=find('#job-list');
  const phase=(id,s)=>pendingResumes?.has(id)?'Queued':({Claimed:'Transferring',Restoring:'Transferring',Pausing:'Transferring',Transferring:s,Queued:s,Verified:s,Verifying:s}[s]??'Needs attention');
  const rank=(id,s)=>({Transferring:0,Verifying:0,Claimed:0,Restoring:0,Pausing:0,Queued:1,Verified:3}[s]??(pendingResumes?.has(id)?1:2));
  const counts=new Map(['Queued','Transferring','Verifying','Verified','Needs attention'].map(s=>[s,0]));
  const filter=find('#job-filter'),order=find('#job-order');filter.onchange=order.onchange=repaint;
  const visible=[...jobs].filter(([id,j])=>{const s=phase(id,j.state);counts.set(s,counts.get(s)+1);return filter.value==='All'||filter.value===s||filter.value==='Unfinished'&&s!=='Verified'});
  const summary=[...counts].map(([s,n])=>`${n} ${s.toLowerCase()}`).join(' · ');
  const summaryText=batchProgress?.active?`Downloading ${batchProgress.current} of ${batchProgress.total} · ${summary}`:summary;
  if(find('#queue-counts').textContent!==summaryText)find('#queue-counts').textContent=summaryText;
  visible.sort(([a,x],[b,y])=>(order.value==='Unfinished first'&&rank(a,x.state)-rank(b,y.state))||String(a).localeCompare(String(b),'en',{numeric:true}));
  const keys=new Set(visible.map(([id])=>id));for(const id of selected)if(!keys.has(id))selected.delete(id);
  function bind(button,action,ids,title){
    button.disabled=!ids.length;button.title=title;button.setAttribute('aria-label',title);
    button.onclick=ids.length?()=>run(action,ids):null;
  }
  const cameraCtx={cameraAvailable,cameraNames:cameraByName?new Set(cameraByName.keys()):null};
  const activeJobRunning=[...jobs.values()].some(j=>['Transferring','Verifying','Claimed','Restoring','Pausing'].includes(j.state));
  const idleQueue=canStartQueued!==false&&!activeJobRunning;
  const pause=targets('pause');
  const hasQueuedFollowups=Boolean(pendingResumes?.size)||Boolean(hasBatchTail);
  const canPauseAll=pause.length>0||hasQueuedFollowups;
  const runnableQueued=idleQueue?[...jobs.entries()].filter(([id,j])=>j.state==='Queued'&&!isOriginalMissingOnCamera(j,cameraCtx)&&!retryFailures?.has(id)&&!pendingResumes?.has(id)&&targets('run',[id]).length).map(([id])=>id):[];
  const resumablePaused=[...jobs.entries()].filter(([id,j])=>!isOriginalMissingOnCamera(j,cameraCtx)&&!retryFailures?.has(id)&&!pendingResumes?.has(id)&&((j.state==='Paused'&&targets('resume',[id]).length)||(j.state==='Transfer paused'&&targets('resume-transfer',[id]).length))).map(([id])=>id);
  const startableAll=[...runnableQueued,...resumablePaused];
  const allAction=!idleQueue&&canPauseAll?'pause':(startableAll.length?'start':(canPauseAll?'pause':'resume'));
  const actionable=id=>jobs.get(id)?.actions?.includes('cancel')&&!['Verifying','Verified'].includes(jobs.get(id).state);
  function bindCancel(b,scope,ids,title){
    b.disabled=!cancelReady||!ids.some(actionable);b.title=title;b.setAttribute('aria-label',title);
    b.onclick=b.disabled?null:()=>cancel(scope,ids);
  }
  bindCancel(find('#cancel-all'),'all',[...jobs.keys()],'Cancel all downloads');
  bindCancel(find('#cancel-picked'),'selected',[...selected],'Cancel selected');
  const clearBtn=find('#clear-finished');
  if(clearBtn){
    const finishedCount=counts.get('Verified')??0;
    clearBtn.disabled=!clearFinished||finishedCount===0;
    clearBtn.textContent=finishedCount>0?`Clear finished (${finishedCount})`:'Clear finished';
    clearBtn.onclick=clearBtn.disabled?null:()=>clearFinished();
  }
  const all=find('#toggle-all');
  if(allAction==='pause'){
    const caption='Pause all queued';
    all.textContent=caption;all.disabled=!canPauseAll;all.title=caption;all.setAttribute('aria-label',caption);
    all.onclick=canPauseAll?()=>(pauseAllQueued?pauseAllQueued(pause):run('pause',pause)):null;
  }else if(allAction==='start'&&runnableQueued.length>0&&resumablePaused.length===0){
    const label='Start all queued downloads';
    all.textContent=`Start queued (${runnableQueued.length})`;
    all.disabled=false;all.title=label;all.setAttribute('aria-label',label);
    all.onclick=()=>resumeAllPaused(runnableQueued);
  }else{
    const listIds=allAction==='start'?startableAll:resumablePaused;
    const label='Resume all paused queue entries';
    all.textContent=listIds.length>0?`Resume all (${listIds.length})`:'Resume all paused';
    all.disabled=!listIds.length;all.title=label;all.setAttribute('aria-label',label);
    all.onclick=listIds.length?()=>resumeAllPaused(listIds):null;
  }
  const pick=find('#pick-jobs');pick.disabled=!keys.size;pick.onclick=()=>{if(selected.size===keys.size)selected.clear();else for(const id of keys)selected.add(id);repaint()};
  pick.textContent=keys.size&&selected.size===keys.size?'Deselect all':'Select all';
  find('#selection-tools').hidden=!selected.size;find('#selection-count').textContent=`${selected.size} selected`;
  for(const a of ['pause','resume']){
    const active=a+'-transfer',single=selected.size===1&&targets(active,selected).length>0;
    const btn=find(`#${a}-jobs`);
    if(a==='resume'&&!single){
      const pickedResumable=[...selected].filter(id=>{
        const j=jobs.get(id);
        return j&&!isOriginalMissingOnCamera(j,cameraCtx)&&!retryFailures?.has(id)&&!pendingResumes?.has(id)&&
          ((j.state==='Queued'&&targets('run',[id]).length)||(j.state==='Paused'&&targets('resume',[id]).length)||(j.state==='Transfer paused'&&targets('resume-transfer',[id]).length));
      });
      const caption='Resume selected queue entries';
      btn.disabled=!pickedResumable.length;btn.title=caption;btn.setAttribute('aria-label',caption);
      btn.onclick=pickedResumable.length?()=>resumeAllPaused(pickedResumable):null;
    }else{
      const verb=single?active:a,caption=(a==='pause'?'Pause':'Resume')+(single?' selected transfer':' selected queue entries');
      bind(btn,verb,targets(verb,selected),caption);
    }
  }
  for(const [id,el] of list.rowsById)if(!keys.has(id)){if(el.contains(document.activeElement))filter.focus();el.remove();list.rowsById.delete(id)}
  if(!keys.size){
    const titleText=jobs.size?'No matching downloads':'Queue empty';
    const hintText=jobs.size?'Change the Show filter above to view all downloads.':'Select clips in Camera Gallery and click Save to PC/NAS, or use Download new files in PC/NAS Gallery.';
    const existing=list.querySelector('.queue-empty');
    if(!existing||existing.dataset.kind!==titleText){
      list.replaceChildren();
      const box=document.createElement('div');box.className='queue-empty';box.dataset.kind=titleText;
      const strong=document.createElement('strong');strong.textContent=titleText;
      const p=document.createElement('p');p.textContent=hintText;
      box.append(strong,p);list.append(box);
    }
  }else{
    list.querySelector('.queue-empty')?.remove();
  }
  if(typeof window.personal?.cachedMediaMeta==='function'&&list.cachedMeta&&list.cachedMetaPending){
    const uncached=[...new Set(visible.map(([,j])=>j.name).filter(n=>n&&!list.cachedMeta.has(n)&&!list.cachedMetaPending.has(n)))];
    if(uncached.length){
      for(const name of uncached)list.cachedMetaPending.add(name);
      const signal=thumbnails.signal;
      Promise.resolve().then(()=>window.personal.cachedMediaMeta(uncached)).then(map=>{
        if(signal.aborted||!list.isConnected)return;
        for(const name of uncached){
          list.cachedMetaPending.delete(name);
          const entry=map&&typeof map==='object'?map[name]:null;
          list.cachedMeta.set(name,{
            thumbnailUrl:entry?.thumbnailUrl??null,
            duration:typeof entry?.duration==='number'&&Number.isFinite(entry.duration)&&entry.duration>0?entry.duration:null,
          });
        }
        repaint();
      }).catch(()=>{
        for(const name of uncached){
          list.cachedMetaPending.delete(name);
          list.cachedMeta.set(name,{thumbnailUrl:null,duration:null});
        }
      });
    }
  }
  let index=0;
  for(const [id,j] of visible){
    let el=list.rowsById.get(id);
    if(!el){el=element(T.queueRow);el.dataset.jobId=String(id);el.querySelector('.scene').style.background='#242424';list.append(el);list.rowsById.set(id,el)}
    if(list.children[index]!==el)list.moveBefore(el,list.children[index]??null);index++;
    const title=`#${id} ${j.name}`,info=details(j);el.querySelector('strong').textContent=j.name;
    const camFile=cameraAvailable&&cameraByName?cameraByName.get(j.name):null;
    const cachedMeta=list.cachedMeta?.get(j.name)??null;
    const isPhoto=/\.jpe?g$/i.test(j.name);
    const durSec=j.duration??camFile?.duration??cachedMeta?.duration??null;
    const durText=isPhoto?'':galleryDuration({name:j.name},durSec);
    const missing=isOriginalMissingOnCamera(j,cameraCtx);
    const retryFailed=retryFailures?.get(id);
    const queuedResume=Boolean(pendingResumes?.has(id));
    const suggestRemove=j.state!=='Verified'&&(missing||Boolean(retryFailed)||j.reason==='Cleanup pending');
    const badge=el.querySelector('.job-badge');
    if(badge){
      const [badgeText,badgeTone]=
        j.state==='Verifying'?['Verifying','active']:
        ['Transferring','Claimed','Restoring','Pausing'].includes(j.state)?['Downloading','active']:
        j.state==='Queued'||queuedResume?['Queued','queued']:
        j.state==='Verified'?['Done','done']:
        suggestRemove?['Remove','danger']:
        ['Blocked','Indeterminate'].includes(j.state)?['Failed','danger']:
        ['Paused','paused'];
      badge.textContent=badgeText;badge.dataset.tone=badgeTone;
    }
    const cancelBtn=el.querySelector('.cancel-job');
    bindCancel(cancelBtn,'row',[id],`Cancel download: ${title}`);
    cancelBtn.classList.toggle('suggest-remove',suggestRemove&&!cancelBtn.disabled);
    cancelBtn.textContent='Delete';
    cancelBtn.title=cancelBtn.disabled&&j.state==='Transferring'?`Pause transfer first to delete: ${title}`:`Delete download: ${title}`;
    el.classList.toggle('removing',Boolean(removingIds?.has(id)));
    el.querySelector('small').textContent=`#${id} \u00b7 ${isPhoto?'Photo':'Video'}${durText?' \u00b7 '+durText:''} \u00b7 ${info}`;
    for(const b of el.querySelectorAll('.job-pick,.queue-file')){
      b.removeAttribute('data-index');b.setAttribute('aria-pressed',String(selected.has(id)));b.onclick=()=>toggle(id);
      b.title=b.matches('.job-pick')?`Select ${title}`:`${title}: ${info}`;b.setAttribute('aria-label',b.title);
    }
    const labels={'recheck-space':'Recheck space',retry:'Retry download','pause-transfer':'Pause transfer','resume-transfer':'Resume transfer',pause:'Pause queued download',resume:'Return to queue',run:'Start download'};
    const allowResumeOrRetry=!missing&&!retryFailed;
    const action=queuedResume?null:Object.keys(labels).find(a=>a!=='run'&&(allowResumeOrRetry||a==='pause'||a==='pause-transfer')&&targets(a,[id]).length),button=el.querySelector('.job-action');
    if(queuedResume){
      button.hidden=false;button.disabled=false;button.textContent='⏸';
      const label=`Cancel queued resume: ${title}`;
      button.title=label;button.setAttribute('aria-label',label);
      button.onclick=()=>unqueueResume(id);
    }else{
      button.hidden=!action;button.disabled=!action;
      if(action){
        if(action==='recheck-space'||action==='retry')button.innerHTML=retryIcon;
        else button.textContent=action.startsWith('pause')?'⏸':'▶';
        bind(button,action,[id],`${labels[action]}: ${title}`);
      }
    }
    let start=el.querySelector('.start-job');if(!start){start=document.createElement('button');start.className='start-job';start.textContent='Start';cancelBtn.before(start)}
    const restart=allowResumeOrRetry&&!queuedResume&&targets('start-over',[id]).length>0,verb=restart?'start-over':'run';
    const startTargets=allowResumeOrRetry&&!queuedResume?targets(verb,[id]):[];
    start.textContent=restart?'Start over...':'Start';start.hidden=!startTargets.length;bind(start,verb,startTargets,`${restart?'Start over...':labels.run}: ${title}`);
    const scene=el.querySelector('.scene');
    const cachedThumbUrl=cachedMeta?.thumbnailUrl??null;
    let thumbKey='',noteText='';
    if(j.filePresent&&j.localPath){thumbKey='local:'+j.localPath}
    else if(camFile){thumbKey='cam:'+(camFile.id??camFile.name)+(cachedThumbUrl?':'+cachedThumbUrl:'')}
    else if(cachedThumbUrl){thumbKey='cached:'+cachedThumbUrl}
    else if(j.state==='Verified'&&j.filePresent===false){thumbKey='note:removed';noteText='File removed'}
    else if(j.state!=='Verified'&&cameraAvailable&&!camFile){thumbKey='note:not-on-camera';noteText='Not on camera'}
    else if(j.state!=='Verified'&&cameraAvailable===false&&!activeJobRunning&&canStartQueued!==false){thumbKey='note:offline';noteText='Camera offline'}
    else if(j.state==='Blocked'||j.state==='Indeterminate'){thumbKey='note:failed';noteText='Failed'}
    else{thumbKey='note:media';noteText=isPhoto?'Photo':'Video'}
    if(el.dataset.thumbKey!==thumbKey){
      el.dataset.thumbKey=thumbKey;
      const fresh=document.createElement('span');fresh.className='scene';fresh.style.background='#242424';
      scene.replaceWith(fresh);
      if(j.filePresent&&j.localPath){
        const ph=document.createElement('span');ph.className='scene-note';ph.textContent=isPhoto?'Photo':'Video';fresh.append(ph);
        list.localThumb?.(fresh,{id:j.localPath,name:j.name,localPath:j.localPath,sourceUrl:j.localPath});
      }else if(camFile){
        const ph=document.createElement('span');ph.className='scene-note';ph.textContent=isPhoto?'Photo':'Video';fresh.append(ph);
        list.cameraThumb?.(fresh,cachedThumbUrl&&!camFile.thumbnailUrl?{...camFile,thumbnailUrl:cachedThumbUrl}:camFile);
      }else if(cachedThumbUrl){
        const img=document.createElement('img');
        img.alt='';img.loading='lazy';img.width=64;img.height=36;img.style.cssText='width:100%;height:100%;object-fit:cover;display:block';
        img.onerror=()=>{img.remove();const ph=document.createElement('span');ph.className='scene-note';ph.textContent=isPhoto?'Photo':'Video';fresh.append(ph)};
        img.src=cachedThumbUrl;
        fresh.append(img);
      }else{
        const note=document.createElement('span');note.className='scene-note';note.textContent=noteText;fresh.append(note);
      }
    }
    const p=el.querySelector('progress');
    const showProgress=['Transferring','Verifying','Restoring','Pausing'].includes(j.state)||(Number.isFinite(j.bytes)&&j.bytes>0&&j.state!=='Verified');
    p.hidden=!showProgress;
    p.setAttribute('aria-label',j.state);
    if(showProgress){
      if(j.total>0&&Number.isFinite(j.bytes)&&j.state!=='Verifying'){p.max=j.total;p.value=j.bytes}
      else if(j.state==='Verifying'||j.state==='Transferring'){p.removeAttribute('value')}
      else{p.max=1;p.value=0}
    }else{
      p.max=1;p.value=j.state==='Verified'?1:0;
    }
  }
}
export function viewerLayout(dlg,file,origin,local){
  dlg.innerHTML=T.viewer;
  const view=dlg.querySelector('.view'),stage=document.createElement('div');stage.className='view-stage';view.replaceWith(stage);stage.append(view);
  dlg.querySelector('#clipName').textContent=file.name;
  const fsName=dlg.querySelector('.fs-clip-name');if(fsName)fsName.textContent=file.name;
  dlg.querySelector('.scene').remove();
  dlg.querySelector('.clip-delete').disabled=true;dlg.querySelector('.clip-delete').lastChild.textContent='Delete';
  bindViewerMarks(dlg,file,origin,local);
  dlg.querySelectorAll('.edge-skip, .transport button').forEach(b=>b.disabled=true);
  const section=dlg.querySelector('.metadata-pane');section.innerHTML='<h3>Metadata</h3><p></p>';
  dlg.querySelector('.viewer-hints').textContent='Space: play/pause · Left/Right: seek · M: mute · F: fullscreen · S: select · H: favorite';
  dlg.querySelector('#clock').textContent='';
  return section.querySelector('p');
}
export function installPlayer(dlg,options={}){
  const {keepTabNavigation=false}=options;
  const view=dlg.querySelector('.view'),player=view.closest('.player'),expand=player.querySelector('.expand');
  const fsExit=player.querySelector('.fs-exit');
  const zoom=player.querySelector('#zoom'),fullscreen=viewerFullscreen(dlg);
  const dock=player.querySelector('.dock');
  const releaseVideo=videoInput(view,()=>player.querySelector('#play').click(),fullscreen.toggle);
  dock.onpointerdown=()=>dock.classList.add('pointer-focus');
  const isPhoto=()=>view.classList.contains('photo-surface')||(Boolean(view.querySelector('img'))&&!view.querySelector('video'));
  let scale=1,offset={x:0,y:0},drag=null;
  function paint(){
    const clamp=(v,n)=>Math.max(-n,Math.min(n,v));
    offset={x:clamp(offset.x,view.clientWidth*(scale-1)/2),y:clamp(offset.y,view.clientHeight*(scale-1)/2)};
    view.style.setProperty('--media-transform',scale===1&&offset.x===0&&offset.y===0?'none':`translate(${offset.x}px,${offset.y}px) scale(${scale})`);
    view.style.cursor=drag?'grabbing':scale>1?'grab':'default';
    zoom.textContent=Math.round(scale*100)+'%';
    zoom.dataset.zoomed=String(scale>1);
    const zoomLabel=isPhoto()
      ?(scale>1?'Click to reset zoom to 100%':'Click to zoom to 200% (scroll up to 600%)')
      :(scale>1?'Click to reset zoom to 100%':'Zoom (scroll to zoom)');
    zoom.title=zoomLabel;
    zoom.setAttribute('aria-label',zoomLabel);
  }
  dlg._syncZoomLabel=paint;
  zoom.onclick=()=>{if(scale>1){scale=1;offset={x:0,y:0}}else if(isPhoto()){scale=2;offset={x:0,y:0}}paint();view.focus({preventScroll:true})};
  view.onwheel=e=>{if(e.target.closest('button,.fs-top-bar')||!e.deltaY)return;e.preventDefault();const r=view.getBoundingClientRect(),photoMode=isPhoto(),maxScale=photoMode?6:4,dir=-Math.sign(e.deltaY),step=photoMode&&((dir>0&&scale>=2)||(dir<0&&scale>2))?0.5:0.25,next=Math.max(1,Math.min(maxScale,scale+dir*step));offset=zoomOffsetAroundPoint(offset,scale,next,e.clientX-r.x-r.width/2,e.clientY-r.y-r.height/2);scale=next;paint()};
  // Keep videoInput's view.ondblclick intact by listening separately for photo double-click zoom.
  const onPhotoDblClick=e=>{
    if(!(e.target instanceof Element)||!e.target.closest('img')||e.target.closest('button,.fs-top-bar'))return;
    e.preventDefault();
    const next=scale>1?1:2;
    if(next===1){
      offset={x:0,y:0};
    }else{
      const r=view.getBoundingClientRect();
      offset=zoomOffsetAroundPoint(offset,scale,next,e.clientX-r.x-r.width/2,e.clientY-r.y-r.height/2);
    }
    scale=next;
    paint();
  };
  view.addEventListener('dblclick',onPhotoDblClick);
  view.onpointerdown=e=>{
    if(e.button!==0||drag||e.target.closest('button,.fs-top-bar'))return;
    e.preventDefault();view.focus({preventScroll:true});e.target.setPointerCapture(e.pointerId);
    drag={id:e.pointerId,x:e.clientX,y:e.clientY,start:offset,moved:false,video:e.target.closest('video')};
  };
  view.onpointermove=e=>{
    if(e.pointerId!==drag?.id)return;
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
    if(Math.hypot(dx,dy)>4)drag.moved=true;
    if(drag.moved&&scale>1){offset={x:drag.start.x+dx,y:drag.start.y+dy};paint()}
  };
  view.onpointerup=e=>{
    if(e.pointerId!==drag?.id)return;
    releaseVideo(!drag.moved&&drag.video?.isConnected&&document.elementFromPoint(e.clientX,e.clientY)===drag.video?drag.video:null);
    drag=null;paint();
  };
  view.onlostpointercapture=()=>{drag=null;paint()};
  const observer=new ResizeObserver(paint);observer.observe(view);
  expand.disabled=false;expand.onclick=fullscreen.toggle;
  if(fsExit)fsExit.onclick=fullscreen.toggle;
  fullscreen.paint();
  dlg.onmousedown=e=>{
    if(e.button===0&&!e.target.closest('button,input,select,textarea,a[href],label,[contenteditable="true"]')){
      e.preventDefault();view.focus({preventScroll:true});
    }
  };
  dlg.onkeydown=e=>{
    dock.classList.remove('pointer-focus');
    if(e.key==='Tab'){if(!keepTabNavigation){e.preventDefault();view.focus({preventScroll:true})}return}
    if(e.key==='Escape'&&(fullscreen.active||e.repeat)){e.preventDefault();if(!e.repeat)fullscreen.toggle();return}
    if(!e.defaultPrevented&&!e.altKey&&!e.metaKey&&!e.shiftKey&&(e.code==='KeyF'||e.key.toLowerCase()==='f'||(!e.ctrlKey&&e.key==='F11'))){e.preventDefault();if(!e.repeat)fullscreen.toggle();return}
    if(e.defaultPrevented||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey)return;
    const mark={s:'.preview-pick',h:'.heart'}[e.key.toLowerCase()];
    if(mark){const markBtn=view.querySelector(mark);if(markBtn){e.preventDefault();if(!e.repeat)markBtn.click()}return}
    if(e.target.closest('.clip-actions button')&&e.code==='Space')return;
    if(keepTabNavigation&&e.code==='Space'){const btn=e.target.closest('button');if(btn&&(!btn.closest('.player')||btn.matches(':focus-visible')))return}
    if(e.target?.id==='volume'&&['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key))return;
    if(e.key==='ArrowUp'||e.key==='ArrowDown'){e.preventDefault();if(!e.repeat)view.querySelector(e.key==='ArrowUp'?'.prev':'.next').click();return}
    const video=view.querySelector('video');if(!video)return;
    if(e.key.toLowerCase()==='m'||e.code==='KeyM'){e.preventDefault();if(!e.repeat)player.querySelector('#mute')?.click();return}
    if(e.code==='Space'){e.preventDefault();if(!e.repeat)player.querySelector('#play').click()}
    if(['ArrowLeft','ArrowRight'].includes(e.key)&&Number.isFinite(video.duration)){e.preventDefault();video.currentTime=Math.min(video.duration,Math.max(0,video.currentTime+(e.key==='ArrowLeft'?-5:5)))}
  };
  paint();
  view.focus({preventScroll:true});
  const cleanup=()=>{observer.disconnect();view.removeEventListener('dblclick',onPhotoDblClick);if(dlg._syncZoomLabel===paint)delete dlg._syncZoomLabel;dlg.onmousedown=dlg.onkeydown=null};
  cleanup.resetZoom=()=>{scale=1;offset={x:0,y:0};paint()};
  return cleanup;
}
let viewerRate=1,viewerVolume=1,viewerMuted=false;
const playIconSvg='<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M7 5l12 7-12 7z"/></svg>';
const pauseIconSvg='<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M7 5h4v14H7zm6 0h4v14h-4z"/></svg>';
const volOnSvg='<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" stroke="none"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a9.5 9.5 0 0 1 0 14"/></svg>';
const volLowSvg='<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" stroke="none"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/></svg>';
const volMutedSvg='<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" stroke="none"/><path d="m22 9-6 6m0-6 6 6"/></svg>';
export function formatPlayerTime(seconds,showHours=false){
  if(!Number.isFinite(seconds)||seconds<0)return '--:--';
  const total=Math.floor(seconds),h=Math.floor(total/3600),m=Math.floor((total%3600)/60),s=total%60;
  const pad=n=>String(n).padStart(2,'0');
  return showHours||h>0?`${h}:${pad(m)}:${pad(s)}`:`${pad(m)}:${pad(s)}`;
}
export function bindTransport(dlg,media){const dock=dlg.querySelector('.dock'),view=dlg.querySelector('.view');Object.assign(media.style,{position:'absolute',inset:'0',width:'100%',height:'100%',objectFit:'contain'});view.prepend(media);media.draggable=false;if(media.tagName!=='VIDEO'){view.classList.remove('video-surface');view.classList.add('photo-surface');view.style.aspectRatio='';dock.hidden=false;dock.style.display='';dock.classList.add('photo-mode');dlg._syncZoomLabel?.();return}
  view.classList.remove('photo-surface');view.classList.add('video-surface');view.style.aspectRatio='16/9';
  dock.hidden=false;dock.style.display='';dock.classList.remove('photo-mode');dlg._syncZoomLabel?.();
  const seek=dlg.querySelector('#seek'),play=dlg.querySelector('#play'),clock=dlg.querySelector('#clock');seek.step='any';seek.min=0;seek.value=0;play.disabled=false;
  const update=()=>{const dur=Number.isFinite(media.duration)?media.duration:NaN,hasHours=Number.isFinite(dur)&&dur>=3600||media.currentTime>=3600;seek.max=Number.isFinite(dur)?dur:0;seek.disabled=!Number.isFinite(dur);seek.value=media.currentTime;clock.textContent=`${formatPlayerTime(media.currentTime,hasHours)} / ${Number.isFinite(dur)?formatPlayerTime(dur,hasHours):'--:--'}`;play.innerHTML=media.paused?playIconSvg:pauseIconSvg;play.ariaLabel=play.title=media.paused?'Play':'Pause'};
  media.onloadedmetadata=media.ontimeupdate=media.onpause=media.onplay=update;seek.oninput=()=>{if(Number.isFinite(media.duration))media.currentTime=Number(seek.value)};play.onclick=()=>media.paused?media.play().catch(()=>{}):media.pause();
  const mute=dlg.querySelector('#mute'),volume=dlg.querySelector('#volume');
  const applyAudio=()=>{
    media.volume=viewerVolume;media.muted=viewerMuted||viewerVolume===0;
    const isMuted=media.muted||media.volume===0;
    if(mute){
      mute.innerHTML=isMuted?volMutedSvg:viewerVolume<0.5?volLowSvg:volOnSvg;
      mute.setAttribute('aria-pressed',String(isMuted));
      mute.ariaLabel=isMuted?'Unmute':'Mute';
      mute.title=isMuted?'Unmute (M)':'Mute (M)';
    }
    if(volume)volume.value=String(isMuted?0:viewerVolume);
  };
  if(mute)mute.onclick=()=>{
    if(viewerMuted||viewerVolume===0){viewerMuted=false;if(viewerVolume===0)viewerVolume=1}
    else viewerMuted=true;
    applyAudio();
  };
  if(volume)volume.oninput=()=>{
    const next=Math.max(0,Math.min(1,Number(volume.value)));
    viewerVolume=next;viewerMuted=next===0;
    applyAudio();
  };
  applyAudio();
  const choices=dlg.querySelectorAll('[aria-label="Playback speed"] button');
  const applyRate=()=>{media.defaultPlaybackRate=media.playbackRate=viewerRate;for(const choice of choices)choice.setAttribute('aria-pressed',String(parseFloat(choice.textContent)===viewerRate))};
  for(const choice of choices)choice.onclick=()=>{viewerRate=parseFloat(choice.textContent);applyRate()};
  applyRate();
  update();}
