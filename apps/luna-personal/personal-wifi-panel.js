import {chooseFirstNetwork} from './personal-wifi-first.js';
import {createElement} from 'react';
import {createRoot} from 'react-dom/client';
import {Select} from './src/ui/Select.tsx';
import './personal-wifi-panel.css';
export function mountWifiPanel(article,api){
  if(!api?.connect)return;
  const el=document.createElement('section');el.className='panel wifi-settings-panel';article.append(el);
  const title=document.createElement('h3');title.textContent='Camera network';el.append(title);
  const text=document.createElement('p');text.className='wifi-status-line';
  const notes=document.createElement('div');notes.className='wifi-notes';

  const savedBlock=document.createElement('div');savedBlock.className='wifi-group';
  const savedLabel=document.createElement('div');savedLabel.className='wifi-group-label';savedLabel.textContent='Saved Windows Wi-Fi profile';
  const pickerRow=document.createElement('div');pickerRow.className='wifi-control-row';
  const options=document.createElement('div');options.className='wifi-select-slot';
  const draftRow=document.createElement('div');draftRow.className='wifi-control-row wifi-draft-row';
  const draftHint=document.createElement('small');draftHint.className='wifi-draft-hint';
  savedBlock.append(savedLabel,pickerRow,draftRow,draftHint);

  const setupBlock=document.createElement('div');setupBlock.className='wifi-group wifi-divider';
  const setupLabel=document.createElement('div');setupLabel.className='wifi-group-label';setupLabel.textContent='First-time setup (new camera)';
  const setupHint=document.createElement('small');setupHint.className='wifi-group-hint';setupHint.textContent='Use the guided wizard if this PC has not connected to your camera Wi-Fi yet.';
  const setupRow=document.createElement('div');setupRow.className='wifi-control-row';
  setupBlock.append(setupLabel,setupHint,setupRow);

  const autoBlock=document.createElement('div');autoBlock.className='wifi-group wifi-divider';
  const autoLabel=document.createElement('div');autoLabel.className='wifi-group-label';autoLabel.textContent='Automatic connection';
  const autoHint=document.createElement('small');autoHint.className='wifi-group-hint';
  autoBlock.append(autoLabel,autoHint);

  el.append(text,notes,savedBlock,setupBlock,autoBlock);
  const root=createRoot(options);
  const observer=new MutationObserver(()=>{if(!el.isConnected){observer.disconnect();root.unmount()}});
  observer.observe(article,{childList:true});
  const button=(parent,label,fn,cls='')=>{const b=document.createElement('button');b.textContent=label;if(cls)b.className=cls;b.onclick=fn;parent.append(b);return b};
  let saved=null,draft=null,adapters=[],busy=false,inventoryLoaded=false;
  let consents={};
  const controls={};
  function showPreferences(result){saved=result.binding;consents=result.consents||{}}
  async function loadPreferences(){showPreferences(await api.wifiPreferences())}
  const key=pair=>pair?JSON.stringify([pair.adapter,pair.profile]):'';
  function paint(){
    if(!el.isConnected)return;
    const a=adapters.find(x=>x.adapter===saved?.adapter);
    const label=row=>adapters.some(x=>x.adapter!==row.adapter&&x.label===row.label)?`${row.label} (${row.adapter})`:row.label||row.adapter;
    const savedLabelText=saved&&`${a?label(a):saved.adapter} / ${saved.profile}`;
    text.textContent=saved?`Saved: ${savedLabelText}`:!inventoryLoaded?'Choose a camera network to enable these options':adapters.length?'Choose a saved Wi-Fi profile.':'No Wi-Fi adapters found.';
    text.dataset.state=saved?'saved':'empty';
    const choices=[],pairs=new Map();notes.replaceChildren();
    for(const row of adapters){
      if(!row.profiles.length||row.problem){const note=document.createElement('p');note.textContent=`${label(row)}: ${row.problem||'No saved profiles'}`;notes.append(note);continue}
      for(const profile of row.profiles){const pair={adapter:row.adapter,profile},value=key(pair);pairs.set(value,pair);choices.push({value,label:`${label(row)} / ${profile}`})}
    }
    if(saved&&!pairs.has(key(saved)))choices.push({value:key(saved),label:savedLabelText+(inventoryLoaded?' (unavailable)':'')});
    root.render(createElement(Select,{variant:'compact',placeholder:'Saved Wi-Fi profile',value:key(draft||saved),options:choices,
      className:'wifi-pair-trigger',contentClassName:'wifi-pair-menu',disabled:busy||!pairs.size,
      onValueChange:value=>{if(busy)return;draft=value===key(saved)?null:pairs.get(value);paint()}}));
    save.disabled=cancel.disabled=busy||!draft;
    save.classList.toggle('primary',!save.disabled);
    draftHint.textContent=draft?'Unsaved selection - click Save camera network to apply, or Cancel to revert.':'';
    draftHint.hidden=!draft;
    refresh.disabled=choose.disabled=busy||!!draft;windows.disabled=busy;
    autoHint.textContent=saved?'Applies to the saved camera network above.':'Save a camera network above to enable these options.';
    for(const [k,input] of Object.entries(controls)){
      input.checked=!!saved&&consents[k]===true;input.disabled=busy||!!draft||!saved;
    }
  }
  async function run(fn){if(busy)return false;busy=true;paint();try{await fn();busy=false;paint();return true}catch(e){draft=null;busy=false;paint();text.textContent=e.message;return false}}
  async function loadInventory(){draft=null;const result=await api.wifiInventory();adapters=result.adapters;inventoryLoaded=true;showPreferences(result)}
  pickerRow.append(options);
  const refresh=button(pickerRow,'Refresh Wi-Fi profiles',()=>run(loadInventory));
  const save=button(draftRow,'Save camera network',()=>run(async()=>{const pair=draft;await api.wifiBind(pair);saved=pair;consents={};draft=null;await loadPreferences()}));
  const cancel=button(draftRow,'Cancel network change',()=>{draft=null;paint()});save.disabled=cancel.disabled=true;
  const choose=button(setupRow,'Choose camera Wi-Fi',async()=>{if(await run(loadInventory)&&el.isConnected){choose.focus();chooseFirstNetwork(el,api,adapters,()=>run(loadInventory))}});
  const windows=button(setupRow,'Open Windows Wi-Fi settings',()=>run(()=>window.luna.openWifiSettings()));
  for(const [k,caption,hint] of [
    ['startup','Connect to Luna when the app opens','If off, click Connect camera in Camera Gallery manually.'],
    ['radio','If PC Wi-Fi is off, turn it on without asking','Only turns on the selected camera Wi-Fi adapter; Ethernet stays untouched.'],
  ]){
    const item=document.createElement('div');item.className='wifi-option-item';
    const lbl=document.createElement('label'),input=document.createElement('input'),desc=document.createElement('small');
    input.type='checkbox';controls[k]=input;lbl.title=hint;lbl.append(input,' '+caption);desc.textContent=hint;
    item.append(lbl,desc);autoBlock.append(item);
    input.onchange=()=>{const value=input.checked,binding=saved;return run(async()=>{
      try{consents=await api.wifiSetConsent(binding,k,value)}catch(error){await loadPreferences();throw error}
    })};
  }
  void run(async()=>{await loadPreferences();await loadInventory()});
}
