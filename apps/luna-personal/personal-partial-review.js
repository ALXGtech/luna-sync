import { createMediaListRow, bindMediaListEnrichment } from './personal-media-row.js';
import { formatByteSpan } from './personal-queue-view.mjs';

export function mountPartialReview(article,button){
  const section=document.createElement('section'),panel=document.createElement('div');
  section.className='partial-review-section';panel.className='partial-review-panel';
  article.append(section);
  let enrichAbort=null;
  const open=button('Review temporary files',async()=>{
    open.disabled=true;enrichAbort?.abort();enrichAbort=new AbortController();panel.replaceChildren();
    const signal=enrichAbort.signal;
    try{
      const {id,rows}=await window.personal.partialReview();let selected=-1;
      if(!rows.length){
        const empty=document.createElement('p');empty.className='dim';empty.textContent='No reviewed temporary files';
        panel.append(empty);return;
      }
      const list=document.createElement('div');list.className='partial-review-list';
      const actions=document.createElement('div');actions.className='row';
      const controls=[],enrichItems=[];
      for(const [i,row] of rows.entries()){
        const label=document.createElement('label'),input=document.createElement('input');
        label.className='partial-review-item';
        input.type='radio';input.name='partial';input.disabled=!row.eligible;input.setAttribute('aria-label',row.name);
        input.onchange=()=>{selected=i;for(const [action,b] of controls)b.disabled=!row.eligible||action==='cleanup'&&!row.suggested};
        const note=[row.path??row.root,row.suggested?'Orphan older than 7 days':row.state].filter(Boolean).join(' \u00b7 ');
        const mediaRow=createMediaListRow({
          compact:true,
          name:row.name,
          bytes:row.bytes,
          sizeText:row.bytes!=null?formatByteSpan(row.bytes):null,
          note,
        });
        label.append(input,mediaRow.el);list.append(label);
        enrichItems.push({el:label,name:row.name,row:mediaRow});
      }
      for(const [action,text] of [['discard','Discard selected partial'],['cleanup','Clean up selected...'],['recover','Recover download']]){
        const b=button(text,()=>{
          const index=selected,row=rows[index],dialog=document.createElement('dialog'),description=document.createElement('p'),btns=document.createElement('div');
          btns.className='actions';
          description.textContent=`${text}: ${row.name} | ${row.path} | ${formatByteSpan(row.bytes)}`;
          dialog.append(description,btns);panel.append(dialog);
          dialog.onclose=()=>dialog.remove();
          button('Cancel',()=>dialog.close(),btns);
          const ok=button('OK',async()=>{
            dialog.close();open.disabled=true;enrichAbort?.abort();panel.replaceChildren();
            try{const result=await window.personal.partialDecision(id,index,action);
              panel.textContent=action==='recover'?`Recovery: ${result.state}`:`Released ${formatByteSpan(result.releasedBytes)}`;
            }catch(e){panel.textContent=e.message}finally{open.disabled=false}
          },btns);ok.className=action==='recover'?'primary':'danger-action';
          dialog.showModal();
        },actions);b.disabled=true;controls.push([action,b]);
      }
      panel.append(list,actions);
      bindMediaListEnrichment({
        root:list,
        items:enrichItems,
        signal,
        resolveCached:typeof window.personal?.cachedMediaMeta==='function'
          ?names=>window.personal.cachedMediaMeta(names)
          :undefined,
      });
    }catch(e){panel.textContent=`Not checked: ${e.message}`}finally{open.disabled=false}
  },section);section.append(panel);
}
