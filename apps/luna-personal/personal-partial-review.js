export function mountPartialReview(article,button){
  const section=document.createElement('section'),panel=document.createElement('div');
  section.className='partial-review-section';panel.className='partial-review-panel';
  article.append(section);
  const open=button('Review temporary files',async()=>{
    open.disabled=true;panel.replaceChildren();
    try{
      const {id,rows}=await window.personal.partialReview();let selected=-1;
      if(!rows.length){
        const empty=document.createElement('p');empty.className='dim';empty.textContent='No reviewed temporary files';
        panel.append(empty);return;
      }
      const list=document.createElement('div');list.className='partial-review-list';
      const actions=document.createElement('div');actions.className='row';
      const controls=[];
      for(const [i,row] of rows.entries()){
        const label=document.createElement('label'),input=document.createElement('input');
        label.className='partial-review-item';
        input.type='radio';input.name='partial';input.disabled=!row.eligible;
        input.onchange=()=>{selected=i;for(const [action,b] of controls)b.disabled=!row.eligible||action==='cleanup'&&!row.suggested};
        label.append(input,[row.name,row.path??row.root,row.bytes!=null?`${row.bytes} bytes`:null,row.suggested?'Orphan older than 7 days':row.state].filter(Boolean).join(' | '));list.append(label);
      }
      for(const [action,text] of [['discard','Discard selected partial'],['cleanup','Clean up selected...'],['recover','Recover download']]){
        const b=button(text,()=>{
          const index=selected,row=rows[index],dialog=document.createElement('dialog'),description=document.createElement('p'),btns=document.createElement('div');
          btns.className='actions';
          description.textContent=`${text}: ${row.name} | ${row.path} | ${row.bytes} bytes`;
          dialog.append(description,btns);panel.append(dialog);
          dialog.onclose=()=>dialog.remove();
          button('Cancel',()=>dialog.close(),btns);
          const ok=button('OK',async()=>{
            dialog.close();open.disabled=true;panel.replaceChildren();
            try{const result=await window.personal.partialDecision(id,index,action);
              panel.textContent=action==='recover'?`Recovery: ${result.state}`:`Released ${result.releasedBytes} bytes`;
            }catch(e){panel.textContent=e.message}finally{open.disabled=false}
          },btns);ok.className=action==='recover'?'primary':'danger-action';
          dialog.showModal();
        },actions);b.disabled=true;controls.push([action,b]);
      }
      panel.append(list,actions);
    }catch(e){panel.textContent=`Not checked: ${e.message}`}finally{open.disabled=false}
  },section);section.append(panel);
}
