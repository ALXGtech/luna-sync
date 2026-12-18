import {compareSizes} from './personal-gallery-size.js';
export function galleryView(grid,rows){
  const buttons=grid.closest('article').querySelectorAll('.view-switch button');
  const storageKey='luna.personal.gallery.view.'+document.body.dataset.gallery;
  const ordinal=new Map(rows.map((row,i)=>[row,i]));
  let mode='List',key='date',dir=-1;
  let groups=[];
  function resizeGroups(){
    for(const {box,items} of groups){
      const count=items.reduce((n,row)=>n+Number(!row.el.hidden),0);
      box.hidden=!count;
      box.style.containIntrinsicHeight=`${count*40}px`;
    }
  }
  try{if(localStorage.getItem(storageKey)==='Timeline')mode='Timeline'}catch{}
  function paint(){
    const timeline=mode==='Timeline';
    grid.classList.toggle('personal-timeline',timeline);
    grid.querySelectorAll('[data-month],.row-group').forEach(h=>h.remove());groups=[];
    rows.sort((a,b)=>{
      if(timeline||key==='date'){
        if(!a.date!==!b.date)return a.date?-1:1;
        if(timeline){const month=a.date.slice(0,7).localeCompare(b.date.slice(0,7));if(month)return dir*month}
      }
      if(key==='size')return compareSizes(a.bytes,b.bytes,dir)||ordinal.get(a)-ordinal.get(b);
      const diff=key==='name'?a.f.name.localeCompare(b.f.name):a.date.localeCompare(b.date);
      return dir*diff||ordinal.get(a)-ordinal.get(b);
    });
    const fragment=document.createDocumentFragment();let last;
    for(const row of rows){
      const {el,date}=row;
      const month=date.slice(0,7);
      if(timeline&&!el.hidden&&month!==last){
        const heading=document.createElement('h3');heading.dataset.month=month||'unknown';
        heading.textContent=month||'Unknown date';fragment.append(heading);last=month;
      }
      if(!timeline&&rows.length>=512){
        let group=groups.at(-1);
        if(!group||group.items.length===32){
          const box=document.createElement('div');box.className='row-group';
          fragment.append(box);group={box,items:[]};groups.push(group);
        }
        group.items.push(row);group.box.append(el);
      }else fragment.append(el);
    }
    grid.append(fragment);
    resizeGroups();
    for(const b of buttons)b.setAttribute('aria-pressed',String(b.textContent===mode));
  }
  for(const b of buttons){
    b.disabled=false;b.onclick=()=>{
      mode=b.textContent;try{localStorage.setItem(storageKey,mode)}catch{}
      paint();
    };
  }
  return {sort(k,d){key=k;dir=d;paint()},filter(){if(mode==='Timeline')paint();else resizeGroups()},
    bandRows(top,bottom){return groups.length?groups.flatMap(({box,items})=>{
      if(box.hidden)return [];const rect=box.getBoundingClientRect();return rect.bottom>top&&rect.top<bottom?items:[];
    }):rows}};
}
