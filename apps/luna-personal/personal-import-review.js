import {galleryCard} from './personal-design.js';
import {observeSizes} from './personal-gallery-size.js';
import {thumbnailRows} from './personal-thumbnails.js';
import {createImportReviewFilter} from './personal-import-review-filter.mjs';
import './personal-import-review.css';

export function reviewCandidates(kind,files,submit,openClip,options={}){
  const opener=document.activeElement;
  const dialog=document.createElement('dialog'),lifetime=new AbortController(),isNew=kind==='new';
  const recycleSet=options.recycleSet instanceof Set?options.recycleSet:new Set();
  dialog.className='import-review';
  dialog.innerHTML=
    '<div class="import-review-head"><h2></h2><div class="import-review-filters filters" role="group" aria-label="Filter clips by type" hidden>'
    +'<button type="button" data-kind="photo" aria-pressed="true"></button>'
    +'<button type="button" data-kind="video" aria-pressed="true"></button>'
    +'</div></div>'
    +'<p class="import-review-note" hidden></p>'
    +'<div class="grid personal-timeline"></div>'
    +'<div class="row import-review-actions"><button type="button" class="import-cancel">Cancel</button><button type="button" class="primary import-confirm"></button></div>';
  const heading=dialog.querySelector('h2'),note=dialog.querySelector('.import-review-note'),filterBar=dialog.querySelector('.import-review-filters'),grid=dialog.querySelector('.grid'),cancel=dialog.querySelector('.import-cancel'),order=dialog.querySelector('.import-confirm');
  const filterButtons=[...filterBar.querySelectorAll('button[data-kind]')];
  const filterState=createImportReviewFilter(files.map(f=>({key:f.id??f.name,name:f.name})),isNew);
  heading.textContent=isNew?'Inspect New':'Restore deleted';
  dialog.ariaLabel=isNew?'Inspect New':'Restore deleted before';
  filterBar.hidden=!(isNew||(filterState.counts.photo>0&&filterState.counts.video>0));
  for(const btn of filterButtons){
    const label=btn.dataset.kind==='photo'?'Photos':'Videos';
    btn.textContent=`${label} (${filterState.counts[btn.dataset.kind]})`;
  }
  if(!isNew){
    const inRecycle=files.filter(f=>recycleSet.has(f.name)).length;
    note.hidden=false;
    note.textContent=inRecycle===files.length&&files.length>0
      ?'All listed files were found in Windows Recycle Bin and will restore instantly without using camera Wi-Fi.'
      :inRecycle>0
        ?'Files found in Windows Recycle Bin restore instantly; others re-download from the camera.'
        :'Not found in Windows Recycle Bin - selected files will re-download from the camera.';
  }
  const observe=thumbnailRows(grid,lifetime.signal,{local:false,allowFetch:true}),cards=[],sizeRows=[];
  const sync=()=>{const count=filterState.selectedKeys().length;order.textContent=`${isNew?'Download':'Restore'} selected (${count})`;order.disabled=!count};
  const markCard=(card,on)=>{card.el.classList.toggle('chosen',on);card.pick.setAttribute('aria-checked',String(on));card.pick.textContent=on?'✓':''};
  const applyFilter=()=>{
    for(const btn of filterButtons)btn.setAttribute('aria-pressed',String(filterState.activeKinds.has(btn.dataset.kind)));
    for(const card of cards){
      card.el.hidden=!filterState.isVisible(card.key);
      markCard(card,filterState.selected.has(card.key));
    }
    sync();
  };
  for(const btn of filterButtons){
    btn.onclick=()=>{filterState.toggleKind(btn.dataset.kind);applyFilter()};
  }
  for(const file of files){
    const key=file.id??file.name;
    const row=galleryCard(key,file,observe,false),{el}=row,watch=el.querySelector('.watch'),pick=el.querySelector('.pick');
    const card={key,file,el,watch,pick};
    cards.push(card);
    sizeRows.push(row);
    watch.onclick=()=>openClip(key,false,watch,file,cards.filter(c=>!c.el.hidden).map(c=>c.watch));
    pick.setAttribute('role','checkbox');pick.ariaLabel=pick.title=file.name;
    if(!isNew){
      const inRecycle=recycleSet.has(file.name);
      const badge=document.createElement('span');
      badge.className='restore-source';
      badge.dataset.source=inRecycle?'recycle':'camera';
      badge.textContent=inRecycle?'Recycle Bin (instant)':'Camera (re-download)';
      el.append(badge);
    }
    pick.onclick=()=>{filterState.setSelected(key,!filterState.selected.has(key));markCard(card,filterState.selected.has(key));sync()};
    grid.append(el);
  }
  observeSizes(sizeRows,lifetime.signal,window.personal?.catalogSize,()=>{});
  grid.addEventListener('keydown',event=>{
    const steps={ArrowLeft:-1,ArrowUp:-1,ArrowRight:1,ArrowDown:1};
    if(!Object.hasOwn(steps,event.key)||event.defaultPrevented||event.shiftKey||event.ctrlKey||event.altKey||event.metaKey)return;
    const visibleWatches=cards.filter(c=>!c.el.hidden).map(c=>c.watch);
    const index=visibleWatches.indexOf(event.target.closest('.watch'));if(index<0)return;
    event.preventDefault();
    const target=visibleWatches[Math.max(0,Math.min(visibleWatches.length-1,index+steps[event.key]))];
    target?.focus({preventScroll:true});target?.scrollIntoView({block:'nearest',inline:'nearest'});
  },{signal:lifetime.signal});
  let done=false;
  const finish=()=>{if(done)return;done=true;lifetime.abort();dialog.remove();if(opener?.isConnected&&!document.querySelector('dialog[open]'))opener.focus({preventScroll:true})};
  applyFilter();cancel.onclick=()=>{dialog.close();finish()};
  order.onclick=()=>{const chosenSet=new Set(filterState.selectedKeys());dialog.close();finish();submit(kind,files.filter(f=>chosenSet.has(f.id??f.name)).map(f=>f.name))};
  dialog.oncancel=e=>{e.preventDefault();dialog.close();finish()};
  dialog.onclose=finish;document.body.append(dialog);dialog.showModal();
}
