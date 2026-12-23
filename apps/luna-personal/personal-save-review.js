import { createMediaListRow, bindMediaListEnrichment, loadCameraItemMeta } from './personal-media-row.js';
import { validBytes } from './personal-gallery-size.js';
import './personal-save-review.css';

// Match the HTML review shell: a bounded modal, explicit selection and confirmation.
export function chooseSaveOriginals({root,rows},signal,options={}){
  const resolveFile=typeof options.resolveFile==='function'?options.resolveFile:()=>null;
  const resolveCached=typeof options.resolveCached==='function'
    ?options.resolveCached
    :(typeof window!=='undefined'&&typeof window.personal?.cachedMediaMeta==='function'
      ?names=>window.personal.cachedMediaMeta(names)
      :undefined);
    const loadItem=typeof options.loadItem==='function'
    ?options.loadItem
    :(typeof window!=='undefined'&&(window.luna?.cacheFile||window.personal?.catalogSize)
      ?(item,sig)=>loadCameraItemMeta(item.file,sig,item.row.getState())
      :undefined);
  const dialog=document.createElement('dialog');
  const life=new AbortController();
  dialog.className='save-review';
  dialog.setAttribute('closedby','any');
  dialog.setAttribute('aria-labelledby','save-review-title');
  dialog.innerHTML='<h2 id="save-review-title">Review Save to PC/NAS</h2><p class="save-review-root"></p><p class="save-review-count"></p><ul></ul><details><summary>Unavailable for download</summary><ul></ul></details><div class="row"><button autofocus>Cancel</button><button class="primary"></button></div>';
  const [eligible,unavailable]=dialog.querySelectorAll('ul'),[cancel,confirm]=dialog.querySelectorAll('button');
  const selected=new Set();
  const byId=new Map(rows.map(row=>[row.id,row]));
  const enrichItems=[];
  const rowNeedsProbe=(file,mediaRow)=>{
    if(!file)return false;
    const st=mediaRow.getState();
    const missingBytes=!validBytes(st.bytes)&&Boolean(file.sizeCatalog);
    const missingThumb=!st.thumbnailUrl;
    const missingDur=st.kind==='video'&&st.duration===null;
    return missingBytes||missingThumb||missingDur;
  };
  const update=()=>{
    const picked=[...selected].map(id=>byId.get(id)).filter(Boolean);
    const freshCount=picked.filter(r=>r.state==='Eligible'||r.restorable).length;
    const resumeCount=picked.filter(r=>r.resumable).length;
    if(freshCount>0&&resumeCount>0)confirm.textContent=`Save & resume (${picked.length})`;
    else if(resumeCount>0)confirm.textContent=`Resume selected (${resumeCount})`;
    else confirm.textContent=`Save selected (${picked.length})`;
    confirm.disabled=!picked.length;
  };
  const saved=rows.filter(row=>row.state==='Already saved').length;
  const pausedCount=rows.filter(row=>row.resumable).length;
  const freshTotal=rows.filter(row=>row.state==='Eligible'||row.restorable).length;
  dialog.querySelector('.save-review-root').textContent=root;
  dialog.querySelector('.save-review-count').textContent=`${saved} of ${rows.length} selected files already verified in this archive.`+(pausedCount>0?` ${pausedCount} already paused in Downloads - resume right here:`:'');
  for(const {id,name,state,resumable,restorable,inRecycleBin} of rows){
    if(state==='Already saved')continue;
    const file=resolveFile(name)??null;
    const bytes=file&&validBytes(file.bytes)?file.bytes:(file&&validBytes(file.size)?file.size:null);
    const duration=file&&typeof file.duration==='number'&&Number.isFinite(file.duration)&&file.duration>0?file.duration:null;
    const thumbnailUrl=file?.thumbnailUrl??null;
    const row=document.createElement('li');
    if(state==='Eligible'||resumable||restorable){
      const label=document.createElement('label'),check=document.createElement('input');
      label.className='save-review-label';
      check.type='checkbox';check.checked=true;check.setAttribute('aria-label',name);selected.add(id);
      check.onchange=()=>{if(check.checked)selected.add(id);else selected.delete(id);update()};
      const note=resumable?(state==='Blocked'?'Interrupted in Downloads (will retry)':'Paused in Downloads (will resume)'):restorable?(inRecycleBin?'Previously deleted (instant restore from Recycle Bin)':'Previously deleted (will re-download from camera)'):'';
      const mediaRow=createMediaListRow({name,kind:file?.kind,thumbnailUrl,duration,bytes,note});
      label.append(check,mediaRow.el);row.append(label);eligible.append(row);
      enrichItems.push({el:row,name,file,row:mediaRow,needsProbe:()=>rowNeedsProbe(file,mediaRow)});
    }else{
      const mediaRow=createMediaListRow({name,kind:file?.kind,thumbnailUrl,duration,bytes,note:state});
      row.append(mediaRow.el);unavailable.append(row);
      enrichItems.push({el:row,name,file,row:mediaRow,needsProbe:()=>rowNeedsProbe(file,mediaRow)});
    }
  }
  if(!freshTotal&&!pausedCount){const row=document.createElement('li');row.textContent='No selected files available to download.';eligible.append(row)}
  dialog.querySelector('details').hidden=!unavailable.childElementCount;
  update();
  return new Promise(resolve=>{
    let choice=null;
    const dismiss=()=>dialog.close();
    dialog.addEventListener('close',()=>{life.abort();signal.removeEventListener('abort',dismiss);dialog.remove();resolve(choice)},{once:true});
    signal.addEventListener('abort',dismiss,{once:true});
    cancel.onclick=dismiss;
    confirm.onclick=()=>{if(selected.size&&!signal.aborted){choice=rows.filter(row=>selected.has(row.id)).map(row=>row.id);dismiss()}};
    document.body.append(dialog);dialog.showModal();
    if(signal.aborted){dismiss();return}
    bindMediaListEnrichment({root:dialog,items:enrichItems,signal:life.signal,maxConcurrency:2,resolveCached,loadItem});
  });
}
