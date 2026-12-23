import {bindHeart} from './personal-viewer-marks.js';
import {createMediaListRow,bindMediaListEnrichment,loadCameraItemMeta} from './personal-media-row.js';
import {validBytes} from './personal-gallery-size.js';

function favorite(row){return row.el.querySelector('.heart').getAttribute('aria-pressed')==='true'}
function count(n,label){return `${n} ${label}${n===1?'':'s'}`}
function cameraPath(file){
  const path=file.href;
  return typeof path==='string'&&path.startsWith('/')&&!path.includes('\\')&&
    path.slice(1).split('/').every(part=>part&&part!=='.'&&part!=='..')?path:null;
}
function bindC3Keys(dialog,safeBtn,confirmBtn){
  dialog.onkeydown=e=>{
    if(e.key==='ArrowRight'||e.key==='ArrowLeft'){
      e.preventDefault();e.stopPropagation();
      if(e.key==='ArrowRight'&&confirmBtn&&!confirmBtn.disabled)confirmBtn.focus();
      else safeBtn.focus();
    }else if(e.key==='Enter'&&e.repeat)e.preventDefault();
  };
}
function appendDownloadLinks(container,downloads,onOpenDownload,onBeforeJump){
  if(!Array.isArray(downloads)||!downloads.length)return;
  container.append('; Needed by downloads: ');
  downloads.forEach((job,idx)=>{
    if(idx>0)container.append(', ');
    const text=`${job.id??'Unknown'} (${job.state})`;
    if(onOpenDownload&&job.id!=null){
      const jump=document.createElement('button');
      jump.type='button';jump.className='job-jump';jump.textContent=text;
      jump.title=`Open download #${job.id} in Downloads`;
      jump.onclick=()=>{onBeforeJump?.();onOpenDownload(job.id)};
      container.append(jump);
    }else container.append(text);
  });
}
function cleanError(err){
  return (err instanceof Error?err.message:String(err)).replace(/^Error invoking remote method '[^']+': Error: /,'');
}
function renderOutcomeList(list,rows){
  list.replaceChildren();
  for(const r of rows??[]){
    const item=document.createElement('li');
    item.textContent=`${r.path}: ${r.status}`+(Array.isArray(r.reasons)&&r.reasons.length?` (${r.reasons.join('; ')})`:'');
    list.append(item);
  }
}
function renderOutcomeInDialog({dialog,status,list,no,yes,result,onRefresh,onClose}){
  const show=res=>{
    status.textContent=res.state+(res.stoppedReason?`: ${res.stoppedReason}`:'');
    renderOutcomeList(list,res.rows);
    yes.disabled=false;
    yes.textContent='Check again';
    yes.onclick=async()=>{
      if(!window.personal?.cameraDeleteCheck)return;
      yes.disabled=true;status.textContent='Checking camera catalog...';
      try{
        const next=await window.personal.cameraDeleteCheck(res.journalId);
        if(!dialog.open)return;
        if(next?.found){res=next;show(next);if(!next.pending)onRefresh?.()}
        else status.textContent='Deletion record already cleared.';
      }catch(e){if(dialog.open){status.textContent=cleanError(e);yes.disabled=false}}
    };
    no.disabled=false;
    no.textContent='Close';
    no.onclick=async()=>{
      if(!res.pending&&res.journalId&&window.personal?.cameraDeleteDismiss){
        await window.personal.cameraDeleteDismiss(res.journalId).catch(()=>{});
      }
      onClose();
    };
    no.focus();
  };
  show(result);
  if(!result.pending)onRefresh?.();
}
function canExecute(report){
  return report?.dryRun===false&&typeof report.token==='string'&&report.token.length>0&&Number(report.requestedEligible)>0&&typeof window.personal?.cameraDeleteDecision==='function';
}
function archiveVerified(row){
  return (row.verified!==undefined?row.verified===true:!row.reasons?.length)&&row.archive?.state==='Found';
}
function archiveLabel(row){
  const state=row.archive?.state??'Not checked';
  if(archiveVerified(row))return 'Found (verified)';
  if(state==='Found')return row.verified===false?'Found (unverified)':'Found';
  if(state==='Not checked'&&row.archive?.reason==='No proven copy mapping')return 'Not checked (not saved to PC/NAS)';
  return state;
}
function rowNameFromPath(p){
  return String(p||'').split('/').filter(Boolean).pop()||String(p||'');
}
function fileMetaProps(file,fallbackName){
  const name=file?.name||fallbackName;
  const bytes=file&&validBytes(file.bytes)?file.bytes:(file&&validBytes(file.size)?file.size:null);
  const duration=file&&typeof file.duration==='number'&&Number.isFinite(file.duration)&&file.duration>0?file.duration:null;
  const thumbnailUrl=file?.thumbnailUrl??null;
  return {name,kind:file?.kind,thumbnailUrl,duration,bytes};
}
function buildRowNoteNodes(row,openDownload,onJump,prefix=''){
  const frag=document.createDocumentFragment();
  const suffix=!row.requested&&/\.lrv$/i.test(row.path)?' (paired LRV cascade on v1.2.7)':'';
  frag.append(`${prefix}${suffix}${prefix?'; ':''}Archive copy: ${archiveLabel(row)}`);
  appendDownloadLinks(frag,row.downloads,openDownload,onJump);
  if(Array.isArray(row.reasons)&&row.reasons.length)frag.append(`; ${row.reasons.join('; ')}`);
  return frag;
}
function rowNeedsProbe(file,rowHandle){
  if(!file)return false;
  const st=rowHandle.getState();
  const missingBytes=!validBytes(st.bytes)&&Boolean(file.sizeCatalog);
  const missingThumb=!st.thumbnailUrl;
  const missingDur=st.kind==='video'&&st.duration===null;
  return missingBytes||missingThumb||missingDur;
}
function enrichDialogRows(root,items,signal){
  if(!items.length)return;
  const resolveCached=typeof window!=='undefined'&&typeof window.personal?.cachedMediaMeta==='function'
    ?names=>window.personal.cachedMediaMeta(names)
    :undefined;
  const loadItem=typeof window!=='undefined'&&(window.luna?.cacheFile||window.personal?.catalogSize)
    ?(item,sig)=>loadCameraItemMeta(item.file,sig,item.row.getState())
    :undefined;
  bindMediaListEnrichment({root,items,signal,maxConcurrency:2,resolveCached,loadItem});
}
function formatRowSummary(rowHandle,row,labelPrefix,openDownload,onJump){
  rowHandle.setNote(buildRowNoteNodes(row,openDownload,onJump,labelPrefix));
}

function subscribeDeleteProgress(statusEl){
  if(typeof window.personal?.onCameraDeleteProgress!=='function')return ()=>{};
  return window.personal.onCameraDeleteProgress(ev=>{
    if(!ev||!statusEl.isConnected)return;
    if(ev.phase==='review'&&ev.total>0)statusEl.textContent=`Checking copies (${ev.done} / ${ev.total})...`;
    else if(ev.phase==='delete'&&ev.total>0)statusEl.textContent=`Deleting from camera (${ev.done} / ${ev.total})...`;
  });
}

export function bindCameraClipDelete(action,getFile,viewer,signal,openDownload,onRefresh){
  let box;
  const focusView=()=>viewer.querySelector('.view')?.focus({preventScroll:true});
  action.textContent='Delete from camera';action.disabled=false;
  signal.addEventListener('abort',()=>box?.close(),{once:true});
  action.onclick=async()=>{
    if(box?.open||signal.aborted||!viewer.open)return;
    const file=getFile(),path=cameraPath(file),fav=viewer.querySelector('.clip-actions .heart')?.getAttribute('aria-pressed')==='true';
    const review=box=document.createElement('dialog');review.setAttribute('aria-label','Delete from camera');
    review.innerHTML='<h2>Delete from camera?</h2><p class="target"></p><p role="status"></p><ul class="dialog-list"></ul><div class="actions"><button type="button" class="no" autofocus>No</button><button type="button" class="yes danger-action" disabled>Delete from camera</button></div>';
    review.querySelector('.target').textContent=path??file.name;
    const status=review.querySelector('[role=status]'),no=review.querySelector('.no'),yes=review.querySelector('.yes'),list=review.querySelector('ul');
    bindC3Keys(review,no,yes);
    let jumping=false,done=false,activeToken=null,unsubProgress=()=>{},enrichLife=new AbortController();
    const finish=()=>{
      if(done)return;done=true;
      enrichLife.abort();
      unsubProgress();
      if(activeToken&&window.personal?.cameraDeleteDecision)void window.personal.cameraDeleteDecision(activeToken,false).catch(()=>{});
      activeToken=null;
      review.remove();if(box===review)box=undefined;
      if(!jumping&&!signal.aborted&&viewer.open)focusView();
    };
    no.onclick=()=>{review.close();finish()};
    review.oncancel=e=>{e.preventDefault();review.close();finish()};
    review.onclose=finish;
    document.body.append(review);review.showModal();no.focus();
    unsubProgress=subscribeDeleteProgress(status);
    const request=window.personal?.cameraReview;
    if(!path||!request){status.textContent='Camera file could not be verified.';return}
    status.textContent='Checking camera file and archive copy...';
    const current=()=>!signal.aborted&&review.open&&getFile()===file;
    const applyReport=(report,prefixMessage)=>{
      const row=report?.rows?.find(r=>r.path===path);
      if(!row||!['Found','Missing','Not checked'].includes(row.archive?.state))throw Error('Review unavailable');
      enrichLife.abort();enrichLife=new AbortController();
      list.replaceChildren();
      const enrichItems=[];
      for(const r of report.rows){
        const item=document.createElement('li');
        const matchedFile=r.path===path?file:null;
        const rowHandle=createMediaListRow(fileMetaProps(matchedFile,rowNameFromPath(r.path)));
        formatRowSummary(rowHandle,r,r.path,openDownload,()=>{jumping=true;review.close();viewer.close()});
        item.append(rowHandle.el);
        list.append(item);
        enrichItems.push({el:item,name:rowHandle.getState().name,file:matchedFile,row:rowHandle,needsProbe:()=>rowNeedsProbe(matchedFile,rowHandle)});
      }
      enrichDialogRows(list,enrichItems,enrichLife.signal);
      if(canExecute(report)){
        activeToken=report.token;yes.disabled=false;
        const eligibleRows=report.rows.filter(r=>!r.reasons?.length);
        const n=eligibleRows.length;
        const unsaved=eligibleRows.some(r=>!archiveVerified(r));
        const hasCascade=eligibleRows.some(r=>!r.requested&&/\.lrv$/i.test(r.path));
        yes.textContent=unsaved?'Delete unsaved clip from camera':'Delete from camera';
        status.textContent=(prefixMessage?prefixMessage+' ':'')+(unsaved
          ?`Warning: not saved to PC/NAS (no verified archive copy). Permanently deletes ${n} camera file${n===1?'':'s'}${hasCascade?' including paired LRV on v1.2.7':''}.`
          :`Archive copy verified (${n} camera file${n===1?'':'s'} affected).`);
      }else{
        activeToken=null;yes.disabled=true;
        status.replaceChildren((prefixMessage?prefixMessage+' ':'')+
          `Archive copy: ${row.archive.state}. Camera deletion is unavailable until the file and any affected files are verified.`+
          (report.queueChecked===true?'':' Downloads could not be checked.'));
        appendDownloadLinks(status,row.downloads,openDownload,()=>{jumping=true;review.close();viewer.close()});
      }
      no.focus();
    };
    yes.onclick=async()=>{
      if(!activeToken||!window.personal?.cameraDeleteDecision)return;
      const token=activeToken;activeToken=null;yes.disabled=no.disabled=true;
      status.textContent='Verifying and deleting from camera...';
      try{
        const res=await window.personal.cameraDeleteDecision(token,true);
        if(!review.open)return;
        if(res?.state==='Review again'&&res.report){
          no.disabled=false;applyReport(res.report,'Selection or copy status changed. Review again.');return;
        }
        renderOutcomeInDialog({dialog:review,status,list,no,yes,result:res,onRefresh,onClose:()=>{
          const removed=res?.rows?.some(r=>r.path===path&&r.status==='Absent after deletion');
          jumping=removed;review.close();finish();if(removed)viewer.close();
        }});
      }catch(e){
        if(review.open){no.disabled=false;yes.disabled=true;status.textContent=cleanError(e);no.focus()}
      }
    };
    try{
      const report=await request({marks:[{path,favorite:fav}],selection:{mode:'selected',visible:[path],selected:[path],unchecked:[]}});
      if(!current())return;
      applyReport(report);
    }catch{if(current())status.textContent='Camera file and archive copy could not be checked.'}
  };
}

export function bindProtectedReview(trigger,rows,openPreview,refreshFilters,selectedSet,openDownload,onRefresh){
  const menu=trigger.nextElementSibling;
  const selectedBtn=menu.querySelector('.delete-clips');
  const action=menu.querySelector('button:not(.delete-clips)');
  trigger.popoverTargetElement=menu;
  const synced=document.createElement('button');synced.type='button';synced.className='danger-action';synced.textContent='Delete synced to PC files...';menu.append(synced);
  const visibleSelected=()=>selectedSet?rows.filter(r=>selectedSet.has(r.id)&&!r.el.hidden):[];
  const sync=()=>{
    const hasSelected=visibleSelected().length>0;
    if(selectedBtn)selectedBtn.disabled=!hasSelected;
    action.disabled=synced.disabled=!rows.some(row=>!favorite(row));
    trigger.disabled=(!selectedBtn||selectedBtn.disabled)&&action.disabled&&synced.disabled;
  };
  if(selectedBtn)selectedBtn.onclick=async()=>{
    if(menu.matches(':popover-open'))menu.hidePopover();
    const chosen=visibleSelected();
    if(!chosen.length)return;
    const photos=chosen.filter(r=>/\.jpe?g$/i.test(r.f.name)).length;
    const composition=`${count(photos,'photo')}, ${count(chosen.length-photos,'video')}`;
    const box=document.createElement('dialog');box.setAttribute('aria-label','Delete from camera');
    box.innerHTML='<h2>Delete from camera?</h2><p class="scope"></p><p role="status"></p><ul class="dialog-list"></ul><div class="actions"><button type="button" class="no" autofocus>No</button><button type="button" class="yes danger-action" disabled></button></div>';
    const no=box.querySelector('.no'),yes=box.querySelector('.yes'),status=box.querySelector('[role=status]'),list=box.querySelector('ul');
    box.querySelector('.scope').textContent=`Selected visible camera items: ${composition}.`;
    yes.textContent=`Delete ${composition} from camera`;
    bindC3Keys(box,no,yes);
    const placeholders=new Map(),fileByPath=new Map(),initItems=[];
    let enrichLife=new AbortController();
    for(const row of chosen){
      const item=document.createElement('li'),path=cameraPath(row.f);
      if(path)fileByPath.set(path,row.f);
      const rowHandle=createMediaListRow({...fileMetaProps(row.f,row.f.name),note:'Checking PC copy...'});
      item.append(rowHandle.el);list.append(item);
      if(path)placeholders.set(path,{item,rowHandle,favorite:favorite(row),file:row.f});
      initItems.push({el:item,name:row.f.name,file:row.f,row:rowHandle,needsProbe:()=>rowNeedsProbe(row.f,rowHandle)});
    }
    let jumping=false,activeToken=null,unsubProgress=()=>{};
    no.onclick=()=>box.close();
    box.onclose=()=>{
      enrichLife.abort();
      unsubProgress();
      if(activeToken&&window.personal?.cameraDeleteDecision)void window.personal.cameraDeleteDecision(activeToken,false).catch(()=>{});
      activeToken=null;box.remove();if(!jumping&&trigger.isConnected)trigger.focus();
    };
    document.body.append(box);box.showModal();no.focus();
    enrichDialogRows(list,initItems,enrichLife.signal);
    unsubProgress=subscribeDeleteProgress(status);
    const request=window.personal?.cameraReview;
    const allPaths=rows.map(row=>({row,path:cameraPath(row.f),favorite:favorite(row)})).filter(x=>x.path);
    const chosenPaths=chosen.map(r=>cameraPath(r.f)).filter(Boolean);
    if(!request||!chosenPaths.length){status.textContent='Camera files could not be verified.';return}
    status.textContent='Checking camera files and archive copies...';
    const current=()=>box.open&&box.isConnected&&trigger.isConnected;
    const applyReport=(report,prefixMessage)=>{
      if(!Array.isArray(report?.rows))throw Error('Review unavailable');
      enrichLife.abort();enrichLife=new AbortController();
      list.replaceChildren();
      const enrichItems=[];
      for(const row of report.rows){
        const item=document.createElement('li');
        const matchedFile=fileByPath.get(row.path)??null;
        const rowHandle=createMediaListRow(fileMetaProps(matchedFile,rowNameFromPath(row.path)));
        formatRowSummary(rowHandle,row,row.path,openDownload,()=>{jumping=true;box.close()});
        item.append(rowHandle.el);
        list.append(item);
        enrichItems.push({el:item,name:rowHandle.getState().name,file:matchedFile,row:rowHandle,needsProbe:()=>rowNeedsProbe(matchedFile,rowHandle)});
      }
      enrichDialogRows(list,enrichItems,enrichLife.signal);
      if(canExecute(report)){
        activeToken=report.token;yes.disabled=false;
        const eligibleRows=report.rows.filter(r=>!r.reasons?.length);
        const nReq=report.requestedEligible,nTot=report.eligible;
        const unsavedAny=eligibleRows.filter(r=>!archiveVerified(r)).length;
        const unsavedReq=eligibleRows.filter(r=>r.requested&&!/\.lrv$/i.test(r.path)&&!archiveVerified(r)).length;
        if(unsavedAny>0){
          const u=unsavedReq||unsavedAny;
          yes.textContent=`Delete ${count(nReq,'item')} from camera`;
          status.textContent=(prefixMessage?prefixMessage+' ':'')+`Warning: ${u} item${u===1?' is':'s are'} not saved to PC/NAS. Permanently deletes ${nReq} item${nReq===1?'':'s'} (${nTot} camera file${nTot===1?'':'s'} including paired LRV on v1.2.7).`;
        }else{
          yes.textContent=`Delete ${count(nReq,'verified item')} from camera`;
          status.textContent=(prefixMessage?prefixMessage+' ':'')+`${nReq} verified item${nReq===1?'':'s'} ready (${nTot} camera file${nTot===1?'':'s'} including companions).`;
        }
      }else{
        activeToken=null;yes.disabled=true;
        status.textContent=(prefixMessage?prefixMessage+' ':'')+
          'Camera deletion is unavailable until the selected files and any affected files are verified.'+
          (report.queueChecked===true?'':' Downloads could not be checked.');
      }
      no.focus();
    };
    yes.onclick=async()=>{
      if(!activeToken||!window.personal?.cameraDeleteDecision)return;
      const token=activeToken;activeToken=null;yes.disabled=no.disabled=true;
      status.textContent='Verifying and deleting from camera...';
      try{
        const res=await window.personal.cameraDeleteDecision(token,true);
        if(!box.open)return;
        if(res?.state==='Review again'&&res.report){
          no.disabled=false;applyReport(res.report,'Selection or copy status changed. Review again.');return;
        }
        renderOutcomeInDialog({dialog:box,status,list,no,yes,result:res,onRefresh,onClose:()=>box.close()});
      }catch(e){
        if(box.open){no.disabled=false;yes.disabled=true;status.textContent=cleanError(e);no.focus()}
      }
    };
    try{
      const report=await request({
        marks:allPaths.map(({path,favorite})=>({path,favorite})),
        selection:{mode:'selected',visible:allPaths.filter(({row})=>!row.el.hidden).map(({path})=>path),selected:chosenPaths,unchecked:[]}
      });
      if(!current())return;
      applyReport(report);
    }catch{if(current())status.textContent='Camera files and archive copies could not be checked.'}
  };
  synced.onclick=async()=>{
    menu.hidePopover();
    const box=document.createElement('dialog');box.setAttribute('aria-label','Delete synced to PC files');
    box.innerHTML='<h2>Delete synced to PC files</h2><p>No files can be deleted until their PC copies and all affected camera files are verified.</p><p role="status"></p><ul class="dialog-list"></ul><div class="actions"><button type="button" class="no">Cancel</button><button type="button" class="yes danger-action" disabled>Delete synced files</button></div>';
    const list=box.querySelector('ul'),cancel=box.querySelector('.no'),yes=box.querySelector('.yes'),status=box.querySelector('[role=status]'),items=document.createDocumentFragment(),placeholders=new Map(),enrichItems=[];
    const enrichLife=new AbortController();
    bindC3Keys(box,cancel,yes);
    for(const row of rows){
      const item=document.createElement('li'),path=cameraPath(row.f),protectedNow=favorite(row);
      const rowHandle=createMediaListRow({...fileMetaProps(row.f,row.f.name),note:protectedNow?'Favorite protected':'Checking PC copy...'});
      item.append(rowHandle.el);items.append(item);
      if(path)placeholders.set(path,{item,rowHandle,favorite:protectedNow,file:row.f});
      enrichItems.push({el:item,name:row.f.name,file:row.f,row:rowHandle,needsProbe:()=>rowNeedsProbe(row.f,rowHandle)});
    }
    let jumping=false,activeToken=null,unsubProgress=()=>{};
    list.append(items);cancel.onclick=()=>box.close();
    box.onclose=()=>{
      enrichLife.abort();
      unsubProgress();
      if(activeToken&&window.personal?.cameraDeleteDecision)void window.personal.cameraDeleteDecision(activeToken,false).catch(()=>{});
      activeToken=null;box.remove();if(!jumping&&trigger.isConnected)trigger.focus();
    };
    document.body.append(box);box.showModal();cancel.focus();
    enrichDialogRows(list,enrichItems,enrichLife.signal);
    unsubProgress=subscribeDeleteProgress(status);
    const request=window.personal?.cameraReview;
    const paths=rows.map(row=>({row,path:cameraPath(row.f),favorite:favorite(row)})).filter(item=>item.path);
    if(!request||!paths.length)return;
    status.textContent='Checking copies and downloads...';
    const current=()=>box.open&&box.isConnected&&trigger.isConnected&&paths.every(mark=>
      cameraPath(mark.row.f)===mark.path&&favorite(mark.row)===mark.favorite);
    const applyReport=(report,prefixMessage)=>{
      if(!Array.isArray(report?.rows))throw Error('Review unavailable');
      const updates=report.rows.map(r=>{
        const placeholder=placeholders.get(r.path);
        const item=placeholder?.item??document.createElement('li');
        const rowHandle=placeholder?.rowHandle??createMediaListRow(fileMetaProps(null,rowNameFromPath(r.path)));
        const state=r.archive?.state;
        if(typeof r.path!=='string'||!['Found','Missing','Not checked'].includes(state))throw Error('Invalid camera review');
        const label=placeholder?.favorite?`${r.path}: Favorite protected`:r.path;
        return {item,rowHandle,row:r,label,existing:!!placeholder};
      });
      const addedEnrichItems=[];
      for(const {item,rowHandle,row,label,existing} of updates){
        formatRowSummary(rowHandle,row,label,openDownload,()=>{jumping=true;box.close()});
        if(!existing){
          const name=rowNameFromPath(row.path);
          item.append(rowHandle.el);list.append(item);
          addedEnrichItems.push({el:item,name,file:null,row:rowHandle,needsProbe:()=>false});
        }
      }
      if(addedEnrichItems.length)enrichDialogRows(list,addedEnrichItems,enrichLife.signal);
      if(canExecute(report)){
        activeToken=report.token;yes.disabled=false;
        const nReq=report.requestedEligible,nTot=report.eligible;
        yes.textContent=`Delete ${count(nReq,'synced item')} from camera`;
        status.textContent=(prefixMessage?prefixMessage+' ':'')+`${nReq} synced item${nReq===1?'':'s'} verified by length and SHA-256 (${nTot} camera file${nTot===1?'':'s'} affected).`;
      }else{
        activeToken=null;yes.disabled=true;
        status.textContent=(prefixMessage?prefixMessage+' ':'')+
          'Found means an archive copy is present. Its match to the camera file is not verified.'+
          (report.queueChecked===true?'':' Downloads could not be checked.');
      }
      cancel.focus();
    };
    yes.onclick=async()=>{
      if(!activeToken||!window.personal?.cameraDeleteDecision)return;
      const token=activeToken;activeToken=null;yes.disabled=cancel.disabled=true;
      status.textContent='Verifying and deleting synced files from camera...';
      try{
        const res=await window.personal.cameraDeleteDecision(token,true);
        if(!box.open)return;
        if(res?.state==='Review again'&&res.report){
          cancel.disabled=false;applyReport(res.report,'Selection or copy status changed. Review again.');return;
        }
        renderOutcomeInDialog({dialog:box,status,list,no:cancel,yes,result:res,onRefresh,onClose:()=>box.close()});
      }catch(e){
        if(box.open){cancel.disabled=false;yes.disabled=true;status.textContent=cleanError(e);cancel.focus()}
      }
    };
    try{
      const report=await request({
        marks:paths.map(({path,favorite})=>({path,favorite})),
        selection:{mode:'synced',visible:paths.filter(({row})=>!row.el.hidden).map(({path})=>path),selected:[],unchecked:[]}
      });
      if(!current())return;
      applyReport(report);
    }catch{
      if(current()){
        status.textContent='Archive copies and downloads could not be checked.';
        for(const {rowHandle,favorite:fav} of placeholders.values()){
          if(!fav)rowHandle.setNote('Archive copy not checked');
        }
      }
    }
  };
  action.onclick=()=>{
    menu.hidePopover();
    const box=document.createElement('dialog');box.setAttribute('aria-label','Protected camera review');
    box.innerHTML='<h2>Protected camera review</h2><p class="scope"></p><p class="summary">Read only. Archive: Not checked. Other files the camera might remove: Unknown.</p><p role="status"></p><ul class="dialog-list protected-list"></ul><div class="actions"><button type="button" class="no">No</button><button type="button" class="yes danger-action" disabled></button></div>';
    const list=box.querySelector('ul'),no=box.querySelector('.no'),yes=box.querySelector('.yes'),summaryEl=box.querySelector('.summary'),statusEl=box.querySelector('[role=status]'),entries=[];
    bindC3Keys(box,no,yes);
    let jumping=false,activeToken=null,reviewSeq=0,unsubProgress=()=>{};
    const enrichLife=new AbortController(),enrichItems=[];
    const clearToken=()=>{
      if(activeToken&&window.personal?.cameraDeleteDecision)void window.personal.cameraDeleteDecision(activeToken,false).catch(()=>{});
      activeToken=null;
    };
    function selectionSummary(){
      const selected=entries.filter(({check})=>check.checked&&!check.disabled);
      const photos=selected.filter(({row})=>/\.jpe?g$/i.test(row.f.name)).length;
      const composition=`${count(photos,'photo')}, ${count(selected.length-photos,'video')}`;
      return {
        composition,
        statusText:`Proposed: ${composition}; ${selected.filter(e=>e.row.el.hidden).length} outside the current filter.`,
      };
    }
    function update(){
      clearToken();yes.disabled=true;
      const {composition,statusText}=selectionSummary();
      box.querySelector('.scope').textContent=`Entire camera catalog: ${rows.length} items, ${rows.filter(r=>r.el.hidden).length} outside the current filter.`;
      statusEl.textContent=statusText;
      yes.textContent=`Delete ${composition} from camera`;
    }
    async function refreshReview(prefixMessage){
      const seq=++reviewSeq;
      const request=window.personal?.cameraReview;
      const allPaths=rows.map(row=>({row,path:cameraPath(row.f),favorite:favorite(row)})).filter(x=>x.path);
      if(!request||!allPaths.length)return;
      const unchecked=entries.filter(({check})=>!check.checked&&!check.disabled).map(({row})=>cameraPath(row.f)).filter(Boolean);
      try{
        const report=await request({
          marks:allPaths.map(({path,favorite})=>({path,favorite})),
          selection:{mode:'except-favorites',visible:allPaths.filter(({row})=>!row.el.hidden).map(({path})=>path),selected:[],unchecked}
        });
        if(!box.open||seq!==reviewSeq||!Array.isArray(report?.rows))return;
        const byPath=new Map(report.rows.map(r=>[r.path,r]));
        for(const entry of entries){
          const p=cameraPath(entry.row.f),r=p&&byPath.get(p);
          if(!r||!['Found','Missing','Not checked'].includes(r.archive?.state)){
            entry.rowHandle.setNote(entry.basePath);
            continue;
          }
          entry.rowHandle.setNote(buildRowNoteNodes(r,openDownload,()=>{jumping=true;box.close()},entry.basePath));
        }
        if(canExecute(report)){
          activeToken=report.token;yes.disabled=false;
          const unsaved=report.rows.some(r=>!r.reasons?.length&&!archiveVerified(r));
          summaryEl.textContent=(prefixMessage?prefixMessage+' ':'')+(unsaved
            ?`Warning: includes items not saved to PC/NAS. ${report.requestedEligible} non-favorite item${report.requestedEligible===1?'':'s'} eligible (${report.eligible} camera file${report.eligible===1?'':'s'} affected including paired LRV on v1.2.7). Favorites stay protected.`
            :`${report.requestedEligible} verified item${report.requestedEligible===1?'':'s'} eligible (${report.eligible} camera file${report.eligible===1?'':'s'} affected including paired LRV on v1.2.7).`);
        }else{
          activeToken=null;yes.disabled=true;
          if(prefixMessage)summaryEl.textContent=prefixMessage;
        }
      }catch{/* Keep read-only fallback when review is unavailable. */}
      finally{
        if(box.open&&seq===reviewSeq&&!no.disabled)statusEl.textContent=selectionSummary().statusText;
      }
    }
    for(const row of rows.filter(r=>!favorite(r))){
      const item=document.createElement('li'),check=document.createElement('input'),watch=document.createElement('button');
      const basePath=row.f.href||row.f.sourceUrl||'Camera path unknown';
      check.type='checkbox';check.checked=true;check.ariaLabel=row.f.name;
      watch.type='button';watch.textContent=row.f.name;watch.title=row.f.name;
      const rowHandle=createMediaListRow({...fileMetaProps(row.f,row.f.name),nameElement:watch,note:basePath});
      item.append(check,rowHandle.el);list.append(item);entries.push({row,check,item,rowHandle,basePath});
      enrichItems.push({el:item,name:row.f.name,file:row.f,row:rowHandle,needsProbe:()=>rowNeedsProbe(row.f,rowHandle)});
      check.onchange=()=>{update();void refreshReview()};
      watch.onclick=()=>{
        openPreview(row.id,watch,row.f);
        const viewer=document.querySelector('dialog[open] .clip-actions'),pick=viewer.querySelector('.preview-pick'),heart=viewer.querySelector('.heart');
        viewer.closest('.view').style.minHeight='96px';
        const repaint=bindHeart(heart,row.f,false);
        function marks(){
          const protectedNow=favorite(row);check.disabled=pick.disabled=protectedNow;
          if(protectedNow)check.checked=false;
          pick.setAttribute('aria-pressed',String(check.checked));pick.textContent=check.checked?'✓':'';
          pick.ariaLabel=pick.title=protectedNow?'Favorite protected from deletion':check.checked?'Remove from deletion list':'Select for deletion';
          update();
        }
        heart.onclick=()=>{row.el.querySelector('.heart').click();repaint();marks()};
        pick.onclick=()=>{check.click();marks()};marks();
        viewer.closest('dialog').addEventListener('close',()=>{item.hidden=favorite(row);no.focus();void refreshReview()},{once:true});
      };
    }
    yes.onclick=async()=>{
      if(!activeToken||!window.personal?.cameraDeleteDecision)return;
      const token=activeToken;activeToken=null;yes.disabled=no.disabled=true;
      statusEl.textContent='Verifying and deleting from camera...';
      try{
        const res=await window.personal.cameraDeleteDecision(token,true);
        if(!box.open)return;
        if(res?.state==='Review again'&&res.report){
          no.disabled=false;
          if(canExecute(res.report)){activeToken=res.report.token;yes.disabled=false}
          summaryEl.textContent='Selection or copy status changed. Review again.';
          statusEl.textContent='Review updated. Confirm again if you still want to delete.';
          no.focus();
          return;
        }
        renderOutcomeInDialog({dialog:box,status:statusEl,list,no,yes,result:res,onRefresh,onClose:()=>box.close()});
      }catch(e){
        if(box.open){no.disabled=false;yes.disabled=true;statusEl.textContent=cleanError(e);no.focus()}
      }
    };
    no.onclick=()=>box.close();
    box.onclose=()=>{enrichLife.abort();unsubProgress();clearToken();box.remove();if(!jumping){refreshFilters();if(trigger.isConnected)trigger.focus()}};
    update();document.body.append(box);box.showModal();no.focus();
    enrichDialogRows(list,enrichItems,enrichLife.signal);
    unsubProgress=subscribeDeleteProgress(statusEl);
    void refreshReview();
  };
  return sync;
}
