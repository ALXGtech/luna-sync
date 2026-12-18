// Dialog structure follows docs/luna-wifi.js:9-11. Windows owns credential entry.
export function chooseFirstNetwork(panel,api,adapters,onSaved){
  const d=document.createElement('dialog');d.setAttribute('aria-labelledby','first-network-title');d.setAttribute('closedby','any');
  d.innerHTML=
    '<div class="dialog-head"><h2 id="first-network-title">Choose camera Wi-Fi</h2><form method="dialog"><button class="dismiss" aria-label="Cancel">&times;</button></form></div>'+
    '<ol class="wifi-steps">'+
      '<li data-step="0"><span class="step-badge">1</span><div><strong>Find or enter the camera Wi-Fi name</strong><small>Pick your PC Wi-Fi adapter and use Bluetooth (confirm on the camera screen if asked) or type the SSID.</small></div></li>'+
      '<li data-step="1"><span class="step-badge">2</span><div><strong>Connect to the camera in Windows Wi-Fi</strong><small>Open Windows Wi-Fi settings, join the camera network with its password, then return here and click Check again.</small></div></li>'+
      '<li data-step="2"><span class="step-badge">3</span><div><strong>Save network</strong><small>Once Windows is connected, save this camera network so LunaSync reconnects automatically next time.</small></div></li>'+
    '</ol>'+
    '<p class="wifi-first-status" role="status">Step 1: Select your Wi-Fi adapter and find or enter the camera network name.</p>'+
    '<form class="answer wifi-first-form">'+
      '<label class="wifi-field"><span>Wi-Fi adapter</span><select required></select></label>'+
      '<label class="wifi-field"><span>Camera network name (SSID)</span><input type="text" required placeholder="e.g. Luna Ultra XXXXXX.OSC"></label>'+
      '<div class="wifi-first-actions"><button class="primary" type="submit">Open Windows Wi-Fi settings</button></div>'+
    '</form>';
  const select=d.querySelector('select'),name=d.querySelector('input'),action=d.querySelector('.primary'),message=d.querySelector('[role=status]'),actions=d.querySelector('.wifi-first-actions'),steps=[...d.querySelectorAll('.wifi-steps li')];
  const readyAdapters=adapters.filter(a=>!a.problem);
  select.add(new Option('Choose adapter',''));for(const a of readyAdapters)select.add(new Option(a.label,a.adapter));
  if(readyAdapters.length===1)select.value=readyAdapters[0].adapter;
  let step=0,busy=false,reviewedProfile=null,pollTimer=null;
  const stopPoll=()=>{if(pollTimer){clearInterval(pollTimer);pollTimer=null}};
  const find=document.createElement('button');find.type='button';actions.append(find);
  const reopen=document.createElement('button');reopen.type='button';reopen.textContent='Reopen Windows Wi-Fi';actions.append(reopen);
  let attempt=null;
  const stop=()=>{stopPoll();if(attempt){const id=attempt;attempt=null;void api.bleCancel(id).catch(()=>{})}};
  find.onclick=async()=>{if(attempt){stop();message.textContent='Enter the camera network name to use Wi-Fi.';paint();return}
    const id=crypto.randomUUID();attempt=id;message.textContent='Looking for the camera via Bluetooth... Confirm on the camera screen if prompted.';paint();
    try{const ssid=await api.blePrepare(id);if(attempt!==id||!d.open)return;if(ssid)name.value=ssid;message.textContent=ssid?'Camera network found. Continue in Windows.':'Enter the camera network name to use Wi-Fi.'}
    catch{if(attempt===id&&d.open)message.textContent='Bluetooth unavailable. Enter the camera network name.'}
    finally{if(attempt===id)attempt=null;paint()}
  };
  reopen.onclick=async()=>{if(busy)return;busy=true;paint();try{await window.luna.openWifiSettings();message.textContent=`Step 2: Waiting for Windows to connect to "${name.value.trim()}"...`}catch(err){message.textContent=err.message}finally{busy=false;paint()}};
  async function checkConnected(manual){
    if(busy||step!==1||!d.open)return;
    const adapter=select.value,ssid=name.value.trim();
    if(manual){busy=true;paint()}
    try{
      const {adapters:rows}=await api.wifiInventory();
      if(!d.open||step!==1)return;
      const row=rows.find(a=>a.adapter===adapter&&!a.problem&&a.connectedProfile&&a.profiles.includes(a.connectedProfile)&&(a.ssid||a.connectedProfile)===ssid);
      if(!row){if(manual)message.textContent='Profile not found on the selected adapter. Check the connection in Windows.';return}
      stopPoll();reviewedProfile=row.connectedProfile;message.textContent=`${row.label} / ${reviewedProfile}`;step=2;paint();
    }catch(err){if(manual)message.textContent=err.message}
    finally{if(manual){busy=false;paint()}}
  }
  const startPoll=()=>{stopPoll();pollTimer=setInterval(()=>{void checkConnected(false)},2000)};
  const onFocus=()=>{if(step===1)void checkConnected(false)};
  window.addEventListener('focus',onFocus);
  function paint(){
    select.disabled=name.disabled=busy||!!attempt||step>0;
    action.disabled=busy||!!attempt||!select.value||!name.value.trim();
    action.textContent=['Open Windows Wi-Fi settings','Check again','Save network'][step];
    find.hidden=step>0;find.disabled=busy;find.textContent=attempt?'Use Wi-Fi instead':'Find camera with Bluetooth';
    reopen.hidden=step!==1;reopen.disabled=busy;
    for(const [index,item] of steps.entries()){
      const state=index<step?'done':index===step?'active':'pending';
      item.dataset.state=state;
      item.querySelector('.step-badge').textContent=state==='done'?'✓':String(index+1);
    }
  }
  select.onchange=name.oninput=paint;
  d.querySelector('.answer').onsubmit=async e=>{e.preventDefault();if(busy||action.disabled)return;
    const adapter=select.value,ssid=name.value.trim();
    if(step===1){await checkConnected(true);return}
    busy=true;paint();
    try{
      if(step===0){await window.luna.openWifiSettings();step=1;message.textContent=`Step 2: Waiting for Windows to connect to "${ssid}"...`;startPoll()}
      else{const profile=reviewedProfile;await api.wifiBind({adapter,profile,ssid,requireRoute:true});if(d.open){onSaved({adapter,profile});d.close()}return}
    }catch(err){message.textContent=err.message;if(step===2){step=1;startPoll()}}
    finally{busy=false;paint()}
  };
  const cleanup=()=>{stop();window.removeEventListener('focus',onFocus)};
  const observer=new MutationObserver(()=>{if(!d.isConnected){cleanup();observer.disconnect()}});
  d.onclose=()=>{cleanup();observer.disconnect();d.remove()};panel.append(d);observer.observe(document.body,{subtree:true,childList:true});paint();d.showModal();select.focus();
}
