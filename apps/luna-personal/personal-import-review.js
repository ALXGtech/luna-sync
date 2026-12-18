import {galleryCard} from './personal-design.js';
import {thumbnailRows} from './personal-thumbnails.js';
import './personal-import-review.css';

export function reviewCandidates(kind,files,submit,openClip,options={}){
  const opener=document.activeElement;
  const dialog=document.createElement('dialog'),lifetime=new AbortController(),isNew=kind==='new';
  const recycleSet=options.recycleSet instanceof Set?options.recycleSet:new Set();
  dialog.className='import-review';dialog.innerHTML='<h2></h2><p class="import-review-note" hidden></p><div class="grid personal-timeline"></div><div class="row"><button>Cancel</button><button class="primary"></button></div>';
  const heading=dialog.querySelector('h2'),note=dialog.querySelector('.import-review-note'),grid=dialog.querySelector('.grid'),[cancel,order]=dialog.querySelectorAll('button');
  heading.textContent=isNew?'Inspect New':'Restore deleted';
  dialog.ariaLabel=isNew?'Inspect New':'Restore deleted before';
  if(!isNew){
    const inRecycle=files.filter(f=>recycleSet.has(f.name)).length;
    note.hidden=false;
    note.textContent=inRecycle===files.length&&files.length>0
      ?'All listed files were found in Windows Recycle Bin and will restore instantly without using camera Wi-Fi.'
      :inRecycle>0
        ?'Files found in Windows Recycle Bin restore instantly; others re-download from the camera.'
        :'Not found in Windows Recycle Bin - selected files will re-download from the camera.';
  }
  const observe=thumbnailRows(grid,lifetime.signal,{local:false,allowFetch:false}),selected=new Set(),watches=[];
  const sync=()=>{order.textContent=`${isNew?'Download':'Restore'} selected (${selected.size})`;order.disabled=!selected.size};
  for(const file of files){
    const key=file.id??file.name;
    const {el}=galleryCard(key,file,observe,false),watch=el.querySelector('.watch'),pick=el.querySelector('.pick');
    watches.push(watch);watch.onclick=()=>openClip(key,false,watch,file,watches);
    pick.setAttribute('role','checkbox');pick.ariaLabel=pick.title=file.name;
    if(!isNew){
      const inRecycle=recycleSet.has(file.name);
      const badge=document.createElement('span');
      badge.className='restore-source';
      badge.dataset.source=inRecycle?'recycle':'camera';
      badge.textContent=inRecycle?'Recycle Bin (instant)':'Camera (re-download)';
      el.append(badge);
    }
    const mark=on=>{if(on)selected.add(key);else selected.delete(key);el.classList.toggle('chosen',on);pick.setAttribute('aria-checked',String(on));pick.textContent=on?'✓':''};
    mark(isNew);pick.onclick=()=>{mark(!selected.has(key));sync()};grid.append(el);
  }
  grid.addEventListener('keydown',event=>{
    const steps={ArrowLeft:-1,ArrowUp:-1,ArrowRight:1,ArrowDown:1};
    if(!Object.hasOwn(steps,event.key)||event.defaultPrevented||event.shiftKey||event.ctrlKey||event.altKey||event.metaKey)return;
    const index=watches.indexOf(event.target.closest('.watch'));if(index<0)return;
    event.preventDefault();
    const target=watches[Math.max(0,Math.min(watches.length-1,index+steps[event.key]))];
    target?.focus({preventScroll:true});target?.scrollIntoView({block:'nearest',inline:'nearest'});
  },{signal:lifetime.signal});
  let done=false;
  const finish=()=>{if(done)return;done=true;lifetime.abort();dialog.remove();if(opener?.isConnected&&!document.querySelector('dialog[open]'))opener.focus({preventScroll:true})};
  sync();cancel.onclick=()=>{dialog.close();finish()};order.onclick=()=>{dialog.close();finish();submit(kind,files.filter(f=>selected.has(f.id??f.name)).map(f=>f.name))};
  dialog.oncancel=e=>{e.preventDefault();dialog.close();finish()};
  dialog.onclose=finish;document.body.append(dialog);dialog.showModal();
}
