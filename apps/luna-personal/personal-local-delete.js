function confirmLocal(review,restoreFocus){
  const dialog=document.createElement('dialog'),head=document.createElement('h2'),text=document.createElement('p'),actions=document.createElement('div');
  const permanent=review.mode==='permanent';
  const title=permanent?'Permanent deletion':'Move to Recycle Bin';
  dialog.setAttribute('aria-label',title);
  head.textContent=title;
  const photos=review.paths.filter(p=>/\.jpe?g$/i.test(p)).length,videos=review.paths.length-photos;
  text.textContent=(permanent?'Too large for the Recycle Bin. Permanently delete? This cannot be undone. ':'Move to Recycle Bin? ')+`PC/NAS: ${review.paths.length} file(s), ${photos} photo(s), ${videos} video(s).`;
  const list=document.createElement('ul');list.className='dialog-list';for(const path of review.paths){const li=document.createElement('li');li.textContent=path;list.append(li)}
  const no=document.createElement('button'),yes=document.createElement('button');
  no.className='no';yes.className='danger-action';actions.className='actions';
  no.textContent='No';yes.textContent=permanent?'Delete permanently':'Move to Recycle Bin';
  no.autofocus=true;actions.append(no,yes);dialog.append(head,text,list,actions);document.body.append(dialog);
  return new Promise(resolve=>{
    let done=false;
    const finish=confirmed=>{
      if(done)return;done=true;
      dialog.remove();
      if(!confirmed)restoreFocus?.();
      resolve(confirmed);
    };
    no.onclick=()=>{dialog.close();finish(false)};
    yes.onclick=()=>{dialog.close('yes');finish(true)};
    dialog.oncancel=e=>{e.preventDefault();dialog.close();finish(false)};
    dialog.onkeydown=e=>{if(e.key==='ArrowRight'||e.key==='ArrowLeft'){
      e.preventDefault();e.stopPropagation();(e.key==='ArrowRight'?yes:no).focus();
    }else if(e.key==='Enter'&&e.repeat)e.preventDefault()};
    dialog.onclose=()=>finish(dialog.returnValue==='yes');
    dialog.showModal();no.focus();
  });
}
export function deleteShortcut(event,button){
  if(event.key!=='Delete'||event.repeat||event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||event.target.closest('input,textarea,select,[contenteditable=true]')||button.disabled||!button.isConnected)return;
  event.preventDefault();button.click();
}
function statusTarget(){return document.querySelector('#status > span')??document.querySelector('#status')}
export function bindLocalDelete(button,selected,refresh,singleD01=false){
  let busy=false;
  function sync(){const files=selected();button.disabled=busy||!files.length||files.some(f=>!f.deleteKey)}
  const focusViewer=()=>button.closest('dialog[open]')?.querySelector('.view')?.focus({preventScroll:true});
  button.onclick=async()=>{
    const files=selected();if(busy||!files.length||files.some(f=>!f.deleteKey))return;
    const current=()=>{const now=selected();return button.isConnected&&now.length===files.length&&now.every((f,i)=>f===files[i])};
    busy=true;sync();
    try{
      const keys=files.map(f=>f.deleteKey);let review=await window.personal.localDeleteReview(singleD01&&keys.length===1?keys[0]:keys);
      while(review){
        const yes=current()&&await confirmLocal(review,focusViewer)&&current();
        review=await window.personal.localDeleteDecision(review.token,yes);
        if(!yes)return;
      }
      if(current())await refresh();
    }catch(error){if(button.isConnected){const el=statusTarget();if(el)el.textContent=error.message.replace(/^Error invoking remote method '[^']+': Error: /,'')}}
    finally{
      busy=false;sync();
      if(current()){
        const view=button.closest('dialog[open]')?.querySelector('.view');
        if(view)view.focus({preventScroll:true});
        else if(!button.disabled&&document.activeElement===document.body)button.focus({preventScroll:true});
      }
    }
  };
  return sync;
}
