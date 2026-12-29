// Approved shell, gallery card and viewer layout. No demo data or camera writes.
import {T,installGallery,fillRows,viewerLayout,bindTransport,installPlayer,queueLayout,drawJobs} from './personal-design.js';
import {bindLocalDelete,deleteShortcut} from './personal-local-delete.js';
import {bindCameraClipDelete} from './personal-protected-review.js';
import {showVideo} from './personal-video.js';
import {formatSize,validBytes} from './personal-gallery-size.js';
import {showCaptureMetadata} from './personal-metadata.js';
import {mountPartialReview} from './personal-partial-review.js';
import {reviewCandidates} from './personal-import-review.js';
import {formatImportSummary} from './personal-import-status.mjs';
import {chooseSaveOriginals} from './personal-save-review.js';
import {createMediaListRow,bindMediaListEnrichment} from './personal-media-row.js';
import {mountWifiPanel} from './personal-wifi-panel.js';
import {galleryReconnect} from './personal-gallery-reconnect.mjs';
import {previewFailure} from './personal-preview-failure.js';
import {renderTelemetry,freshnessMs} from './personal-telemetry.mjs';
import {bindHeart} from './personal-viewer-marks.js';
import {mountWebcamTab} from './personal-webcam-panel.js';
import {mountShootingTab} from './personal-shooting-panel.js';
import {bindDownloadsBand} from './personal-downloads-band.js';
import {createPhotoPrefetchCache} from './personal-photo-prefetch.mjs';
const releaseStreamEntry=entry=>{if(entry?.streamed&&entry.source)void Promise.resolve(window.personal?.releasePreview?.(entry.source)).catch(()=>{})};
const photoPrefetch=createPhotoPrefetchCache({maxEntries:2,releaseEntry:releaseStreamEntry});
let lastSample,telemetryExpiry,activeTab='camera',liveStatus=null,hadConnectionDrop=false,stripTabHooks=null;
const $ = s => document.querySelector(s), article = $('article'), dlg = $('dialog');
const stripTpl=document.createElement('template');stripTpl.innerHTML=T.cameraStrip;
const globalStrip=stripTpl.content.firstElementChild;
$('header').after(globalStrip);
const status=$('#status');status.replaceChildren();const queueLink=document.createElement('button'),message=document.createElement('span');queueLink.id='queue-link';queueLink.textContent='Downloads  >  Queue empty';queueLink.title='Open download queue';queueLink.onclick=()=>downloads.click();status.append(queueLink,message);
const files = new Map();
const cameraFiles=new Map();
// N01: MediaGallery.tsx (Luna AI Cut 44e672b, MIT) uses file IDs and the
// scroll container. Personal additionally remounts rows for each scanned root.
const sessionKey='personal.gallery-context.v1';
const previousPage=JSON.parse(sessionStorage.getItem(sessionKey)??'null');
const contexts=new Map(previousPage?.contexts??[]);
let captureGallery, pendingConnection, activeSaveReview, leaveActiveTab;
let recovery, galleryLease, releaseLoss, cameraView, viewerSession, retryNumber=0;
let startupRead, currentRead, disconnected=false, stopping=Promise.resolve();
function setActiveTab(tab){
  activeTab=tab;
  document.body.dataset.page=tab;
}
const isLiveStarting=(st=liveStatus)=>st?.state==='starting';
const isLiveRunning=(st=liveStatus)=>Boolean(st&&st.state!=='starting'&&(st.state==='streaming'||st.state==='stalled'||((st.webcamActive||st.shootingActive)&&st.state!=='off'&&st.state!=='stopped'&&st.state!=='error')));
const isLiveBusy=(st=liveStatus)=>isLiveStarting(st)||isLiveRunning(st);
function buildLiveTelemetrySample(st){
  if(!st)return null;
  const camera=typeof st.batteryPercent==='number'&&Number.isFinite(st.batteryPercent)
    ?{level:st.batteryPercent,charging:st.batteryCharging===true}
    :null;
  const remote=typeof st.remoteBatteryPercent==='number'&&Number.isFinite(st.remoteBatteryPercent)
    ?{level:st.remoteBatteryPercent,charging:st.remoteBatteryCharging===true}
    :null;
  const storage=st.storage??null;
  if(!camera&&!remote&&!storage)return null;
  return {camera,remote,storage,observedAt:st.telemetryObservedAt};
}
function clearFileSessionForLive(){
  photoPrefetch.clear();
  activeSaveReview?.abort();
  recovery?.stop();recovery=undefined;
  releaseLoss?.();releaseLoss=undefined;
  galleryLease=undefined;
  startupRead=undefined;
  currentRead=undefined;
  pendingConnection=undefined;
  retryNumber=0;
  cameraAvailable=false;
  cameraFiles.clear();
  lastSample=null;
  if(showingJobs)paintJobs();
}
function scheduleTelemetryExpiry(strip,sample,connected){
  clearTimeout(telemetryExpiry);
  if(!connected||!sample||!strip?.isConnected)return;
  const age=Date.now()-sample.observedAt;
  if(!(age>=0&&age<freshnessMs))return;
  telemetryExpiry=setTimeout(()=>{
    if(strip.isConnected)renderTelemetry(strip,sample,false);
  },Math.max(0,sample.observedAt+freshnessMs-Date.now()));
}
function repaintGlobalStrip(){
  if(!globalStrip?.isConnected)return;
  const connLabel=globalStrip.querySelector('.strip-conn-label');
  const action=globalStrip.querySelector('button');
  action.disabled=false;
  const liveStarting=isLiveStarting();
  const liveRunning=isLiveRunning();
  const fileBusy=Boolean(retryNumber||startupRead||pendingConnection);
  let activeSample=null;
  let isConnected=false;
  if(liveStarting){
    globalStrip.dataset.state='joining';
    connLabel.textContent='Starting Live...';
    action.title=action.textContent='Cancel';
  }else if(liveRunning){
    const w=liveStatus?.webcamActive===true;
    const s=liveStatus?.shootingActive===true;
    const modeLabel=w&&s?'Webcam + Shooting':w?'Webcam':s?'Shooting':'';
    globalStrip.dataset.state='connected';
    connLabel.textContent=modeLabel?`Luna Ultra · Live (${modeLabel})`:'Luna Ultra · Live';
    action.title=action.textContent=w&&s?'Stop Live':w?'Stop Webcam':'Disconnect Live';
    activeSample=buildLiveTelemetrySample(liveStatus);
    isConnected=true;
  }else if(cameraAvailable){
    globalStrip.dataset.state='connected';
    connLabel.textContent='Luna Ultra connected';
    action.title=action.textContent='Disconnect camera';
    activeSample=lastSample;
    isConnected=true;
  }else if(fileBusy){
    globalStrip.dataset.state='joining';
    connLabel.textContent=retryNumber?`Reconnecting (${retryNumber}/3)`:'Connecting...';
    action.title=action.textContent='Cancel';
  }else{
    globalStrip.dataset.state='offline';
    connLabel.textContent='Camera offline';
    action.title=action.textContent=hadConnectionDrop?'Reconnect':'Connect camera';
  }
  renderTelemetry(globalStrip,activeSample,isConnected);
  scheduleTelemetryExpiry(globalStrip,activeSample,isConnected);
  const fileState=cameraAvailable?'connected':fileBusy?'joining':'offline';
  stripTabHooks?.onStateChange?.(fileState);
}
globalStrip.querySelector('button').onclick=()=>{
  if(isLiveRunning()||isLiveStarting()){
    const w=liveStatus?.webcamActive===true;
    const s=liveStatus?.shootingActive===true;
    if(w&&s)void window.personal?.live?.stopAll?.().catch(()=>{});
    else if(w)void window.personal?.live?.stop?.('webcam').catch(()=>{});
    else if(s)void window.personal?.live?.stop?.('shooting').catch(()=>{});
    else void window.personal?.live?.stopAll?.().catch(()=>{});
    return;
  }
  if(pendingConnection){
    if(stripTabHooks?.onCancelPending)stripTabHooks.onCancelPending();
    else{disconnected=true;cancelConnection();repaintGlobalStrip()}
    return;
  }
  if(cameraAvailable||retryNumber||startupRead){
    hadConnectionDrop=false;
    const hook=cameraAvailable?stripTabHooks?.onDisconnect:(stripTabHooks?.onCancelPending??stripTabHooks?.onDisconnect);
    if(hook){hook();return}
    disconnected=true;releaseGalleryLease();return;
  }
  if(activeTab==='shooting'||activeTab==='webcam'){
    const btn=article.querySelector('.lw-session-btn');
    if(btn&&!btn.disabled)btn.click();
    else void window.personal?.live?.start?.(activeTab).catch(()=>{});
    return;
  }
  if(activeTab==='camera'){void gallery(false,true);return}
  disconnected=false;hadConnectionDrop=false;startFileSession(true);repaintGlobalStrip();
};
window.personal?.onTelemetry?.(sample=>{
  if(!sample||!cameraAvailable||isLiveBusy())return;
  lastSample=sample;
  repaintGlobalStrip();
});
function stopConnection(id){
  if(id&&window.personal?.connect)stopping=window.personal.connectCancel(id).catch(()=>{});
}
function retainGallery(id){
  if(!window.personal?.onGalleryLost)return;
  galleryLease=id;recovery=galleryReconnect({read:key=>window.personal.galleryRetry(key),connected:fresh=>{retryNumber=0;rememberCamera(fresh);cameraView?.connected(fresh)},offline:()=>{if(cameraView)cameraView.offline();else releaseGalleryLease()},
    waiting:attempt=>{hadConnectionDrop=true;activeSaveReview?.abort();retryNumber=attempt;cameraAvailable=false;cameraFiles.clear();lastSample=null;viewerSession?.lost();cameraView?.waiting(attempt);repaintGlobalStrip();if(showingJobs)paintJobs()}});
  recovery.arm(id);releaseLoss=window.personal.onGalleryLost(recovery.lost);
}
function rememberCamera(items){
  const wasAvailable=cameraAvailable;cameraAvailable=true;hadConnectionDrop=false;
  if(items.telemetry&&(!wasAvailable||!lastSample||items.telemetry.observedAt>=lastSample.observedAt))lastSample=items.telemetry;
  else if(!wasAvailable)lastSample=null;
  cameraFiles.clear();
  for(const file of Array.isArray(items)?items:items.files)cameraFiles.set(file.id??file.name,file);
  viewerSession?.connected(Array.isArray(items)?items:items.files);
  repaintGlobalStrip();
  if(showingJobs)paintJobs();
}
function startFileSession(manual=false){
  if(isLiveBusy())return;
  const id=crypto.randomUUID(),read={id};startupRead=read;
  read.result=(async()=>{
    try{
      if(manual){await stopping;if(startupRead!==read)return null}
      const items=await (manual?window.personal.connect(id):window.personal?.connect?window.personal.wifiStartup(id):null);
      if(startupRead!==read||items==null)return null;
      retainGallery(id);rememberCamera(items);return items;
    }catch(err){
      if(manual&&startupRead===read){
        hadConnectionDrop=true;
        message.textContent=(err instanceof Error?err.message:String(err)).replace(/^Error invoking remote method '[^']+': Error: /,'');
        repaintGlobalStrip();
      }
      throw err;
    }finally{if(startupRead===read){startupRead=undefined;repaintGlobalStrip()}}
  })();
  // The initial view may be local, or may leave before the operation settles.
  read.result.catch(()=>{});
}
function currentCatalog(id){
  if(currentRead?.id===id)return currentRead.result;
  const read={id};currentRead=read;
  read.result=window.personal.galleryCurrent(id).finally(()=>{if(currentRead===read)currentRead=undefined});return read.result;
}
function releaseGalleryLease(){
  photoPrefetch.clear();
  activeSaveReview?.abort();
  recovery?.stop();recovery=undefined;releaseLoss?.();releaseLoss=undefined;
  const id=galleryLease??startupRead?.id;galleryLease=undefined;startupRead=undefined;currentRead=undefined;
  retryNumber=0;cameraAvailable=false;cameraFiles.clear();lastSample=null;
  stopConnection(id);
  repaintGlobalStrip();
  if(showingJobs)paintJobs();
}
function cancelConnection(){
  const id=pendingConnection;pendingConnection=undefined;
  stopConnection(id);
  repaintGlobalStrip();
}
function leaveGallery(){
  photoPrefetch.clear();
  leaveActiveTab?.();leaveActiveTab=null;
  activeSaveReview?.abort();
  cameraView=undefined;
  stripTabHooks=null;
  cancelConnection();
  captureGallery?.();captureGallery=null;
  article.scrollTop=0;
}
window.addEventListener('pagehide',()=>{
  releaseGalleryLease();
  ++pageToken;cancelConnection();
  captureGallery?.();
  sessionStorage.setItem(sessionKey,JSON.stringify({contexts:[...contexts],folder:document.body.dataset.gallery==='folder'}));
});
let pageToken = 0, previewToken = 0, origin, objectUrl;
let cameraAvailable=false;
$('header small').textContent='Luna Sync v1.1.2 · by ALXGtech';
function button(text, action, parent) {
  const b = document.createElement('button'); b.textContent = text; b.onclick = action; parent.append(b); return b;
}
const navIcons = {
  camera: '<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3" y="3" width="18" height="8.5" rx="3.5"/><circle cx="9" cy="7.25" r="2"/><circle cx="15" cy="7.25" r="1.65"/><path d="M15.5 11.5v2l-3.5 1v2m-3.5 0h7a1.5 1.5 0 0 1 1.5 1.5V20a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 20v-2a1.5 1.5 0 0 1 1.5-1.5z"/></svg>',
  folder: '<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M3 6.5A2.5 2.5 0 0 1 5.5 4H9l2 2.5h7.5A2.5 2.5 0 0 1 21 9v8.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/></svg>',
  downloads: '<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 4v11m0 0-4-4m4 4 4-4"/><path d="M4 17v2a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-2"/></svg>',
  shooting: '<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8m8 0h2.5A1.5 1.5 0 0 1 20 5.5V8m0 8v2.5a1.5 1.5 0 0 1-1.5 1.5H16m-8 0H5.5A1.5 1.5 0 0 1 4 18.5V16"/><circle cx="12" cy="12" r="3"/></svg>',
  webcam: '<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="12" cy="10" r="6"/><circle cx="12" cy="10" r="2.2"/><path d="M8.5 19.5h7M12 16v3.5"/></svg>',
  settings: '<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 7h10m4 0h2M4 17h4m4 0h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg>',
};
function navButton(text, iconKey, action, parent) {
  const b = document.createElement('button');
  b.type = 'button';
  b.innerHTML = `${navIcons[iconKey]}<span class="nav-label"></span>`;
  b.querySelector('.nav-label').textContent = text;
  b.onclick = action;
  parent.append(b);
  return b;
}
const camera = navButton('Camera Gallery', 'camera', () => gallery(false), $('nav'));
camera.classList.add('camera-nav');
const folder = navButton('PC/NAS Gallery', 'folder', () => gallery(true), $('nav'));
import {activeBatchProgress,details,eligible,failure,formatByteSpan,progressJob,spaceMessage,staleMs} from './personal-queue-view.mjs';
const jobs=new Map(),selectedJobs=new Set(),jobRevision=new Map(),expiry=new Map();
const activeBatchIds=new Set(),activeBatchTail=new Set(),retryFailures=new Map(),removingIds=new Set(),pendingResumes=new Map();
const spaceReports=new WeakMap(),checkingSpace=new WeakSet();
let showingJobs=false,editPending=false,workerPending=false,savePending=0,footerId,queueRevision=0,historyRequest=0;
const activeTransferStates=new Set(['Transferring','Verifying','Claimed','Restoring','Pausing']);
const isTransferActive=()=>workerPending||savePending>0||[...jobs.values()].some(j=>activeTransferStates.has(j.state));
let focusJobId=null;
function focusJobRow(){
  if(focusJobId==null||!showingJobs)return;
  const row=[...article.querySelectorAll('.queue-line')].find(el=>el.dataset.jobId===String(focusJobId));
  if(!row)return;
  focusJobId=null;
  const target=row.querySelector('.queue-file')??row;
  target.scrollIntoView({block:'center',inline:'nearest'});
  target.focus({preventScroll:true});
}
function openDownload(jobId){
  focusJobId=jobId;
  downloads.click();
}
const downloads=navButton('Downloads','downloads',async()=>{
  leaveGallery();
  setActiveTab('downloads');
  const token=++pageToken;showingJobs=true;files.clear();document.body.classList.remove('camera-gallery');delete document.body.dataset.gallery;
  for(const b of [camera,folder,shooting,webcam,settings])b.classList.remove('active');downloads.classList.add('active');message.textContent='';$('#title').textContent='Downloads';queueLayout(article);
  const downloadsLife=new AbortController();leaveActiveTab=()=>downloadsLife.abort();
  repaintGlobalStrip();
  bindDownloadsBand(article,article.querySelector('#job-list'),selectedJobs,paintJobs,downloadsLife);
  mountPartialReview(article.querySelector('.downloads-shell')??article,button);paintJobs();focusJobRow();try{await loadJobs();if(pageToken===token)focusJobRow()}catch(e){if(pageToken===token)message.textContent=e.message}
},$('nav'));
const shooting=navButton('Shooting','shooting',()=>{
  leaveGallery();setActiveTab('shooting');++pageToken;showingJobs=false;files.clear();
  for(const b of [camera,folder,downloads,webcam,settings])b.classList.remove('active');shooting.classList.add('active');
  document.body.classList.remove('camera-gallery');delete document.body.dataset.gallery;
  $('#title').textContent='Shooting';message.textContent='';
  leaveActiveTab=mountShootingTab(article,{
    liveApi:window.personal?.live,
    lunaApi:window.luna,
    onOpenDownloads:()=>downloads.click(),
    onMessage:t=>{message.textContent=t},
  });
  repaintGlobalStrip();
},$('nav'));
const webcam=navButton('Webcam','webcam',()=>{
  leaveGallery();setActiveTab('webcam');++pageToken;showingJobs=false;files.clear();
  for(const b of [camera,folder,downloads,shooting,settings])b.classList.remove('active');webcam.classList.add('active');
  document.body.classList.remove('camera-gallery');delete document.body.dataset.gallery;
  $('#title').textContent='Webcam';message.textContent='';
  leaveActiveTab=mountWebcamTab(article,{
    liveApi:window.personal?.live,
    lunaApi:window.luna,
    onOpenDownloads:()=>downloads.click(),
    onMessage:t=>{message.textContent=t},
  });
  repaintGlobalStrip();
},$('nav'));
const webcamLiveDot=document.createElement('span');
webcamLiveDot.className='nav-live-badge';webcamLiveDot.textContent='LIVE';webcamLiveDot.hidden=true;
webcam.append(' ',webcamLiveDot);
function applyLiveStatus(st){
  const prevBusy=isLiveBusy(liveStatus);
  liveStatus=st??null;
  const nextBusy=isLiveBusy(st);
  webcamLiveDot.hidden=st?.webcamActive!==true;
  if(nextBusy&&(!prevBusy||cameraAvailable||startupRead||pendingConnection||retryNumber||galleryLease)){
    clearFileSessionForLive();
  }
  if(st?.state==='error')hadConnectionDrop=true;
  if(prevBusy&&!nextBusy&&activeTab==='camera'){
    disconnected=true;
    void gallery(false);
    return;
  }
  repaintGlobalStrip();
}
if(window.personal?.live?.onStatus){
  window.personal.live.onStatus(applyLiveStatus);
  window.personal.live.status().then(applyLiveStatus).catch(()=>{});
}
const settings=navButton('Settings','settings',async()=>{
  leaveGallery();setActiveTab('settings');const token=++pageToken;showingJobs=false;files.clear();
  for(const b of [camera,folder,downloads,shooting,webcam])b.classList.remove('active');settings.classList.add('active');
  document.body.classList.remove('camera-gallery');delete document.body.dataset.gallery;
  $('#title').textContent='Settings';message.textContent='';
  repaintGlobalStrip();
  article.innerHTML='<h1 class="sr-only-heading">Settings</h1><section class="panel settings-folder-panel"><h3>PC/NAS media folder</h3><p id="path" class="settings-path-box"></p><div class="settings-control-row"></div><div class="settings-options wifi-divider"></div></section>';
  mountWifiPanel(article,window.personal);
  const folderPanel=article.querySelector('.settings-folder-panel'),folderActions=folderPanel.querySelector('.settings-control-row'),folderOptions=folderPanel.querySelector('.settings-options');
  const path=$('#path'),choose=button('Choose folder',async()=>{
    choose.disabled=true;
    try {
      const selected=await window.luna.chooseTransferDirectory('download',path.textContent);
      if(!selected||token!==pageToken)return;
      const saved=await window.luna.saveSettings({personalGalleryFolder:selected});
      path.textContent=saved.personalGalleryFolder;
    }catch(e){if(token===pageToken)message.textContent=e.message}finally{choose.disabled=false}
  },folderActions);
  choose.title='Choose PC/NAS folder';choose.disabled=true;
  const locate=button('Locate moved folder...',async()=>{
    locate.disabled=true;
    try {
      const candidate=await window.luna.chooseTransferDirectory('download',path.textContent);
      if(!candidate||token!==pageToken)return;
      const box=document.createElement('dialog');box.setAttribute('aria-label','Locate moved PC/NAS folder');
      box.innerHTML='<h2>Locate moved PC/NAS folder</h2><p class="current"></p><p class="target"></p><p role="status">Checking folder identity and archive history...</p><div class="actions"><button type="button" class="no" autofocus>Close</button> <button type="button" class="open-downloads" hidden>Open Downloads</button> <button type="button" class="apply primary" disabled>Apply relocation</button></div>';
      box.querySelector('.current').textContent=`Current: ${path.textContent}`;
      box.querySelector('.target').textContent=`Candidate: ${candidate}`;
      const statusEl=box.querySelector('[role=status]'),closeBtn=box.querySelector('.no'),openDownloadsBtn=box.querySelector('.open-downloads'),applyBtn=box.querySelector('.apply');
      let reviewToken=null,busy=false;
      const finish=()=>{if(box.open)box.close();box.remove();if(locate.isConnected)locate.focus()};
      closeBtn.onclick=()=>{if(!busy)finish()};
      box.oncancel=e=>{if(busy){e.preventDefault();return}finish()};
      openDownloadsBtn.onclick=()=>{if(busy)return;finish();$('nav')?.querySelector('button[data-page="downloads"],button:nth-child(3)')?.click()};
      applyBtn.onclick=async()=>{
        if(busy||!reviewToken||typeof window.personal?.locateApply!=='function')return;
        busy=true;applyBtn.disabled=true;closeBtn.disabled=true;
        statusEl.textContent='Updating archive folder binding...';
        try {
          const applied=await window.personal.locateApply(candidate,reviewToken);
          if(applied?.candidate)path.textContent=applied.candidate;
          reviewToken=null;
          if(box.open)statusEl.textContent=applied?.message??'Archive folder updated.';
        } catch(err) {
          reviewToken=null;
          if(box.open)statusEl.textContent=err.message.replace(/^Error invoking remote method '[^']+': Error: /,'');
        } finally {
          busy=false;closeBtn.disabled=false;
          if(box.open)closeBtn.focus();
        }
      };
      document.body.append(box);box.showModal();closeBtn.focus();
      try {
        const result=await window.personal.locateReview(candidate);
        if(box.open){
          statusEl.textContent=result?.message??'Archive review complete. Binding unchanged.';
          if(typeof result?.token==='string'&&typeof window.personal?.locateApply==='function'){
            reviewToken=result.token;
            applyBtn.disabled=false;
          }
          closeBtn.focus();
        }
      } catch(err) {
        if(box.open){
          const text=err.message.replace(/^Error invoking remote method '[^']+': Error: /,'');
          statusEl.textContent=text;
          if(/unfinished archive jobs/i.test(text))openDownloadsBtn.hidden=false;
          closeBtn.focus();
        }
      }
    }catch(e){if(token===pageToken)message.textContent=e.message}finally{locate.disabled=false}
  },folderActions);
  locate.title='Review a moved PC/NAS archive without moving files or changing history';locate.disabled=true;
  const label=document.createElement('label'),auto=document.createElement('input');label.className='settings-check';auto.type='checkbox';auto.disabled=true;
  label.append(auto,' Automatically download new camera files');folderOptions.append(label);
  auto.onchange=async()=>{auto.disabled=true;try{auto.checked=(await window.luna.saveSettings({personalAutoNew:auto.checked})).personalAutoNew===true}
    catch(e){auto.checked=!auto.checked;if(token===pageToken)message.textContent=e.message}finally{auto.disabled=false}};
  const lrvLabel=document.createElement('label'),lrv=document.createElement('input');lrvLabel.className='settings-check';lrv.type='checkbox';lrv.disabled=true;
  const lrvHint="Save the camera's smaller LRV preview files alongside the original MP4 videos.";
  lrvLabel.title=lrvHint;lrv.setAttribute('aria-description',lrvHint);
  lrvLabel.append(lrv,' Also save low-resolution previews');folderOptions.append(lrvLabel);
  lrv.onchange=async()=>{lrv.disabled=true;try{lrv.checked=(await window.luna.saveSettings({personalSaveLrv:lrv.checked})).personalSaveLrv===true}
    catch(e){lrv.checked=!lrv.checked;if(token===pageToken)message.textContent=e.message}finally{lrv.disabled=false}};
  try{const saved=await window.luna.getSettings();path.textContent=saved.personalGalleryFolder;choose.disabled=false;locate.disabled=!window.personal?.locateReview;auto.checked=saved.personalAutoNew===true;auto.disabled=false;lrv.checked=saved.personalSaveLrv===true;lrv.disabled=false}
  catch{if(token===pageToken)message.textContent='Could not read folder settings.'}
  if(token!==pageToken)return;
  const formatCacheBytes=bytes=>{
    if(!Number.isFinite(bytes)||bytes<0)return 'Unavailable';
    if(bytes===0)return '0 MB';
    const gib=1024*1024*1024,mib=1024*1024;
    if(bytes>=gib)return `${(bytes/gib).toFixed(2)} GB`;
    if(bytes<0.01*mib)return '<0.01 MB';
    return `${(bytes/mib).toFixed(bytes>=10*mib?1:2)} MB`;
  };
  const cachePanel=document.createElement('section');
  cachePanel.className='panel settings-folder-panel settings-cache-panel';
  cachePanel.innerHTML='<h3>Cache &amp; temporary files</h3><div class="settings-cache-meta"><span class="cache-thumbs">Thumbnails: loading...</span><span class="cache-temp">Temporary files: loading...</span><span class="cache-free">Free space on cache drive: loading...</span></div><small class="dim">Thumbnails cap: 200 MB. Cache clears automatically if free disk space drops below 10 GB. Camera videos stream without saving .lrv copies.</small><div class="settings-control-row"><button type="button" class="cache-clear-btn">Clear cache</button><span role="status" class="dim cache-status"></span></div>';
  folderPanel.after(cachePanel);
  const thumbsLine=cachePanel.querySelector('.cache-thumbs');
  const tempLine=cachePanel.querySelector('.cache-temp');
  const freeLine=cachePanel.querySelector('.cache-free');
  const clearBtn=cachePanel.querySelector('.cache-clear-btn');
  const cacheStatus=cachePanel.querySelector('.cache-status');
  const paintCacheStats=stats=>{
    if(!stats||token!==pageToken)return;
    const countLabel=stats.thumbnailsCount===1?'1 file':`${stats.thumbnailsCount} files`;
    const driveLabel=stats.cacheDrive?`on ${stats.cacheDrive} (cache drive)`:'on cache drive';
    thumbsLine.textContent=`Thumbnails: ${formatCacheBytes(stats.thumbnailsBytes)} (${countLabel}, limit ${formatCacheBytes(stats.limitBytes)})`;
    tempLine.textContent=`Temporary files: ${formatCacheBytes(stats.tempBytes)}`;
    freeLine.textContent=stats.lowSpace
      ? `Free space ${driveLabel}: ${formatCacheBytes(stats.freeBytes)} (below ${formatCacheBytes(stats.reserveBytes)} reserve - auto-clearing cache)`
      : `Free space ${driveLabel}: ${formatCacheBytes(stats.freeBytes)}`;
    freeLine.classList.toggle('low-space',stats.lowSpace===true);
  };
  if(typeof window.personal?.cacheStats==='function'){
    window.personal.cacheStats().then(paintCacheStats).catch(()=>{
      if(token!==pageToken)return;
      thumbsLine.textContent='Thumbnails: unavailable';
      tempLine.textContent='Temporary files: unavailable';
      freeLine.textContent='Free space on cache drive: unavailable';
    });
  } else {
    clearBtn.disabled=true;
    thumbsLine.textContent='Thumbnails: unavailable';
    tempLine.textContent='Temporary files: unavailable';
    freeLine.textContent='Free space on cache drive: unavailable';
  }
  clearBtn.onclick=async()=>{
    if(typeof window.personal?.cacheClear!=='function')return;
    clearBtn.disabled=true;
    cacheStatus.textContent='Clearing cache...';
    try{
      const res=await window.personal.cacheClear();
      if(token!==pageToken)return;
      if(res?.stats)paintCacheStats(res.stats);
      cacheStatus.textContent=(res?.reclaimedBytes??0)>0?`Cleared ${formatCacheBytes(res.reclaimedBytes)}`:'Cache already clean';
    }catch(e){
      if(token===pageToken)cacheStatus.textContent=e.message.replace(/^Error invoking remote method '[^']+': Error: /,'');
    }finally{
      clearBtn.disabled=false;
    }
  };
},$('nav'));
function label(j){return `#${j.id} ${j.name}: ${details(j)}`}
function batchReport(result){
  const rows=result.results??[result];if(rows.length===1){const [j]=rows;return j.id!=null?label(j):`${j.name}: ${details(j)}`}
  const counts=new Map();for(const j of rows)counts.set(j.state,(counts.get(j.state)??0)+1);
  return `${rows.length} files: `+[...counts].map(([s,n])=>`${n} ${s}`).join(', ');
}
const startsWorker=a=>a==='run'||a==='resume-transfer'||a==='start-over'||a==='retry';
const queueableWorker=a=>a==='run'||a==='resume-transfer'||a==='retry';
function targets(action,scope){
  if(typeof window.personal?.queueAction!=='function')return [];
  if(action==='start-over'&&(workerPending||savePending))return [];
  if(!startsWorker(action)&&editPending)return [];
  return eligible(jobs,action,scope);
}
function unqueueResume(id){pendingResumes.delete(id);paintJobs()}
async function runBatch(ids){
  if(!ids.length)return;
  photoPrefetch.clear();
  const token=pageToken;
  workerPending=true;
  activeBatchTail.clear();
  for(const id of ids){
    activeBatchTail.add(id);
    retryFailures.delete(id);
    pendingResumes.delete(id);
  }
  paintJobs();message.textContent='';
  try{
    await window.personal.queueRunBatch(ids);
  }catch(e){
    if(token===pageToken)message.textContent=failure(String(e?.message??e).replace(/^Error invoking remote method '[^']+': Error: /,''));
  }
  activeBatchTail.clear();
  try{await loadJobs()}catch(e){if(token===pageToken)message.textContent=String(e?.message??e)}
  finally{workerPending=false;paintJobs();drainPendingResumes();if(!workerPending&&!savePending)stripTabHooks?.onTransferIdle?.()}
}
function drainPendingResumes(){
  if(workerPending||savePending||!pendingResumes.size)return;
  const entries=[...pendingResumes.entries()];
  const batchable=entries.filter(([id,action])=>(action==='run'||action==='resume-transfer')&&eligible(jobs,action,[id]).length);
  if(batchable.length>=2&&typeof window.personal?.queueRunBatch==='function'){
    const ids=batchable.map(([id])=>id);
    for(const id of ids)pendingResumes.delete(id);
    void runBatch(ids);
    return;
  }
  for(const [id,action] of entries){
    pendingResumes.delete(id);
    if(eligible(jobs,action,[id]).length){void run(action,[id]);return}
  }
  paintJobs();
}
async function resumeAllPaused(ids){
  const pausedIds=ids.filter(id=>jobs.get(id)?.state==='Paused');
  if(pausedIds.length)await run('resume',pausedIds);
  const runnable=ids.filter(id=>{
    const state=jobs.get(id)?.state;
    return (state==='Queued'&&eligible(jobs,'run',[id]).length)||
      (state==='Transfer paused'&&eligible(jobs,'resume-transfer',[id]).length);
  });
  if(!runnable.length){paintJobs();return}
  if(!workerPending&&!savePending){
    if(runnable.length>1&&typeof window.personal?.queueRunBatch==='function'){void runBatch(runnable);return}
    if(runnable.length===1){
      const id=runnable[0];
      void run(jobs.get(id)?.state==='Transfer paused'?'resume-transfer':'run',[id]);
      return;
    }
  }
  for(const id of runnable){
    pendingResumes.set(id,jobs.get(id)?.state==='Transfer paused'?'resume-transfer':'run');
  }
  paintJobs();
  drainPendingResumes();
}
async function pauseAllQueued(ids){
  const wasActive=workerPending||savePending>0;
  pendingResumes.clear();
  activeBatchTail.clear();
  paintJobs();
  if(wasActive&&typeof window.personal?.queueStopAfterCurrent==='function'){
    await window.personal.queueStopAfterCurrent().catch(()=>{});
  }
  if(ids.length)await run('pause',ids,wasActive);
}
function toggle(id){
  if(id!==undefined){if(!selectedJobs.delete(id))selectedJobs.add(id)}
  else if(selectedJobs.size===jobs.size)selectedJobs.clear();else for(const key of jobs.keys())selectedJobs.add(key);
  paintJobs();
}
async function run(action,scope,wasActive=false){
  const ids=targets(action,scope);if(!ids.length)return;
  if(action==='recheck-space'){
    const row=jobs.get(ids[0]),page=pageToken;
    if(checkingSpace.has(row))return;
    checkingSpace.add(row);spaceReports.set(row,'Checking available space...');paintJobs();
    let report;
    try{report=spaceMessage(await window.personal.queueAction(action,ids))}
    catch{report='Could not confirm available space.'}
    checkingSpace.delete(row);
    if(page===pageToken&&jobs.get(row.id)===row)spaceReports.set(row,report);else spaceReports.delete(row);
    paintJobs();return;
  }
  if(queueableWorker(action)&&(workerPending||savePending)){
    pendingResumes.set(ids[0],action);
    paintJobs();
    return;
  }
  const token=pageToken,worker=startsWorker(action);if(worker){workerPending=true;photoPrefetch.clear()}else editPending=true;
  if(action==='retry')retryFailures.delete(ids[0]);
  for(const id of ids)pendingResumes.delete(id);
  paintJobs();message.textContent='';
  try{
    if(action==='start-over'){
      const review=await window.personal.restartReview(ids[0]);
      const confirm=token===pageToken&&await confirmRestart(review);
      await window.personal.restartDecision(review.token,confirm&&token===pageToken);
    }else if(action==='pause'){
      const activeAtStart=wasActive||workerPending||savePending>0;
      const ownWorkerStates=new Set(['Claimed','Transferring','Verifying','Verified','Restoring','Pausing','Transfer paused']);
      let currentIds=ids;
      for(let attempt=0;attempt<=2;attempt++){
        try{
          await window.personal.queueAction('pause',currentIds);
          break;
        }catch(e){
          const msg=String(e?.message??e);
          if(attempt<2&&/Queue selection changed|no longer eligible/i.test(msg)&&(activeAtStart||workerPending||savePending>0)){
            const {jobs:freshRows}=await window.personal.jobs();
            const freshMap=new Map(freshRows.map(r=>[r.id,r]));
            const moved=currentIds.filter(id=>!eligible(freshMap,'pause',[id]).length);
            const ownWorkerClaimed=moved.length>0&&moved.every(id=>ownWorkerStates.has(freshMap.get(id)?.state));
            if(ownWorkerClaimed){
              const remaining=currentIds.filter(id=>eligible(freshMap,'pause',[id]).length);
              if(!remaining.length)break;
              currentIds=remaining;
              continue;
            }
          }
          throw e;
        }
      }
    }else await window.personal.queueAction(action,ids);
  }catch(e){
    const friendly=failure(String(e?.message??e).replace(/^Error invoking remote method '[^']+': Error: /,''));
    if(action==='retry')retryFailures.set(ids[0],friendly);
    if(token===pageToken)message.textContent=friendly;
  }
  try{await loadJobs()}catch(e){for(const id of ids)if(jobs.has(id))jobs.get(id).actions=[];if(token===pageToken)message.textContent=String(e?.message??e)}
  finally{if(worker)workerPending=false;else editPending=false;paintJobs();drainPendingResumes();if(!workerPending&&!savePending)stripTabHooks?.onTransferIdle?.()}
}
function confirmRestart({name,bytes}){
  const d=document.createElement('dialog');d.setAttribute('aria-label','Start over?');
  const head=document.createElement('div');head.className='dialog-head';
  const h2=document.createElement('h2');h2.textContent='Start over?';
  const close=button('×',()=>d.close(),head);close.className='dismiss';close.setAttribute('aria-label','Close');
  head.prepend(h2);
  const text=document.createElement('p');text.textContent=`Discard ${formatByteSpan(bytes)} downloaded and start ${name} again?`;
  const row=document.createElement('div');row.className='actions';
  const keep=button('Keep paused',()=>d.close(),row);keep.className='no';
  const over=button('Start over',()=>d.close('confirm'),row);over.className='danger-action';
  d.append(head,text,row);
  document.body.append(d);return new Promise(resolve=>{d.onclose=()=>{d.remove();resolve(d.returnValue==='confirm')};d.showModal();keep.focus()});
}
function confirmResumePaused(name){
  const d=document.createElement('dialog');d.setAttribute('aria-label','Resume paused download?');
  const head=document.createElement('div');head.className='dialog-head';
  const h2=document.createElement('h2');h2.textContent='Already paused in Downloads';
  const close=button('×',()=>d.close(),head);close.className='dismiss';close.setAttribute('aria-label','Close');
  head.prepend(h2);
  const p=document.createElement('p');p.textContent=`${name} already has a paused download in Downloads. Resume downloading now?`;
  const row=document.createElement('div');row.className='actions';
  const cancelBtn=button('Cancel',()=>d.close(),row);
  const resumeBtn=button('Resume download',()=>d.close('resume'),row);resumeBtn.className='primary';
  d.append(head,p,row);
  document.body.append(d);return new Promise(resolve=>{d.onclose=()=>{d.remove();resolve(d.returnValue==='resume')};d.showModal();resumeBtn.focus()});
}
function confirmCancel(items){
  const d=document.createElement('dialog'),head=document.createElement('div'),title=document.createElement('h2'),list=document.createElement('ul');
  const enrichLife=new AbortController(),enrichItems=[];
  head.className='dialog-head';list.className='dialog-list';
  title.textContent='Cancel downloads?';d.setAttribute('aria-label',title.textContent);
  const close=button('×',()=>d.close(),head);close.className='dismiss';close.setAttribute('aria-label','Close review');
  head.prepend(title);
  d.append(head,list);
  let bytes=0;
  for(const i of items){
    const li=document.createElement('li'),root=i.root??jobs.get(i.id)?.root;
    const statusNote=i.eligible?'':(i.reason?`Excluded (${i.reason})`:'Excluded');
    const pathText=i.path??(root?root+'\\'+i.name:'');
    const note=[`#${i.id}`,i.state,pathText,statusNote].filter(Boolean).join(' \u00b7 ');
    const mediaRow=createMediaListRow({
      compact:true,
      name:i.name,
      bytes:i.bytes,
      sizeText:i.bytes===null?'Size unknown':formatByteSpan(i.bytes),
      note,
    });
    li.append(mediaRow.el);list.append(li);
    enrichItems.push({el:li,name:i.name,row:mediaRow});
    if(i.eligible)bytes+=i.bytes;
  }
  const summary=document.createElement('p');summary.textContent=`Space to free: ${formatByteSpan(bytes)}`;d.append(summary);
  const actions=document.createElement('div');actions.className='actions';
  const keep=button('Keep on pause',()=>d.close('keep'),actions);keep.className='no';
  const del=button('Delete download',()=>d.close('apply'),actions);
  del.setAttribute('aria-label','Cancel and free space');
  del.className='danger-action';
  del.disabled=!items.some(i=>i.eligible);
  d.append(actions);
  document.body.append(d);return new Promise(resolve=>{
    d.onclose=()=>{enrichLife.abort();const decision=d.returnValue||'dismiss';d.remove();resolve(decision)};
    d.showModal();keep.focus();
    bindMediaListEnrichment({
      root:list,
      items:enrichItems,
      signal:enrichLife.signal,
      resolveCached:typeof window.personal?.cachedMediaMeta==='function'
        ?names=>window.personal.cachedMediaMeta(names)
        :undefined,
    });
  });
}
async function cancel(scope,ids){
  if(editPending)return;editPending=true;const page=pageToken;
  for(const id of ids){removingIds.add(id);pendingResumes.delete(id)}
  paintJobs();message.textContent='';
  try{
    const review=await window.personal.cancelReview(scope,ids);
    if(review.requiresConfirmation){removingIds.clear();paintJobs()}
    const decision=page!==pageToken?'dismiss':review.requiresConfirmation?await confirmCancel(review.items):'apply';
    if(decision==='apply'){for(const i of review.items)if(i.eligible)removingIds.add(i.id);paintJobs()}
    await window.personal.cancelDecision(review.token,page===pageToken?decision:'dismiss');
    if(decision==='apply'&&page===pageToken)for(const i of review.items)if(i.eligible){jobRevision.delete(i.id);retryFailures.delete(i.id);pendingResumes.delete(i.id)}
  }catch(e){if(page===pageToken){const text=e.message.replace(/^Error invoking remote method '[^']+': Error: /,'');message.textContent=text.includes('Review again')?text:text+' Review again.'}}
  finally{
    try{await loadJobs()}catch(e){if(page===pageToken)message.textContent=e.message}
    removingIds.clear();editPending=false;paintJobs();
  }
}
async function clearFinished(){
  if(editPending||!window.personal?.queueClearFinished)return;
  editPending=true;const page=pageToken;paintJobs();message.textContent='';
  try{
    await window.personal.queueClearFinished();
    if(page===pageToken){
      for(const [id,row] of jobs)if(row.state==='Verified')jobRevision.delete(id);
      if(footerId!=null&&jobs.get(footerId)?.state==='Verified')footerId=null;
    }
  }catch(e){if(page===pageToken)message.textContent=e.message.replace(/^Error invoking remote method '[^']+': Error: /,'')}
  finally{
    try{await loadJobs()}catch(e){if(page===pageToken)message.textContent=e.message}
    editPending=false;paintJobs();
  }
}
function paintJobs(){
  for(const id of [...retryFailures.keys()]){
    const j=jobs.get(id);
    if(!j||['Verified','Transferring','Verifying','Claimed'].includes(j.state))retryFailures.delete(id);
  }
  for(const [id,act] of [...pendingResumes.entries()]){
    const j=jobs.get(id);
    if(!j||['Verified','Transferring','Verifying','Claimed','Restoring','Pausing','Paused'].includes(j.state)||
      (act==='run'&&j.state!=='Queued')||
      (act==='resume-transfer'&&j.state!=='Transfer paused')||
      (act==='retry'&&!['Blocked','Indeterminate'].includes(j.state)))pendingResumes.delete(id);
  }
  for(const id of [...activeBatchTail]){
    const j=jobs.get(id);
    if(!j||!['Queued','Transfer paused'].includes(j.state))activeBatchTail.delete(id);
  }
  const cameraByName=cameraAvailable?new Map([...cameraFiles.values()].map(f=>[f.name,f])):null;
  const ctx={cameraAvailable,cameraNames:cameraByName?new Set(cameraByName.keys()):null};
  const queuedFollowups=new Set([...pendingResumes.keys(),...activeBatchTail]);
  const batchProgress=activeBatchProgress(jobs,activeBatchIds,queuedFollowups);
  const activeStates=new Set(['Transferring','Verifying','Claimed','Restoring','Pausing']);
  const activeTransfer=workerPending||savePending>0||[...jobs.values()].some(j=>activeStates.has(j.state));
  let current=jobs.get(footerId);
  if(!current||!activeStates.has(current.state)){
    const running=[...jobs.values()].find(j=>activeStates.has(j.state));
    if(running){current=running;footerId=running.id}
  }
  const batchPrefix=batchProgress?.active?`${batchProgress.current} of ${batchProgress.total} | `:'';
  queueLink.title=current?`Open download queue: ${batchPrefix}${label(current)}`:'Open download queue';
  queueLink.textContent='Downloads  >  '+(current?`${batchPrefix}#${current.id} ${details({...current,root:null,role:null,reason:null})}`:'Queue empty');
  queueLink.onclick=()=>{downloads.click();$('#job-filter')?.focus()};
  if(showingJobs)drawJobs(article,jobs,{repaint:paintJobs,details:j=>{
    const rowCtx={...ctx,activeTransfer,retryFailedReason:retryFailures.get(j.id),removing:removingIds.has(j.id),queuedResume:pendingResumes.has(j.id)};
    return spaceReports.has(j)?`${details({...j,reason:null},performance.now(),rowCtx)} | ${spaceReports.get(j)}`:details(j,performance.now(),rowCtx);
  },selected:selectedJobs,toggle,targets,run,cancel,cancelReady:!editPending&&!!window.personal?.cancelReview,clearFinished:!editPending&&window.personal?.queueClearFinished?clearFinished:null,cameraAvailable,cameraByName,batchProgress,retryFailures,removingIds,pendingResumes,unqueueResume,resumeAllPaused,canStartQueued:!workerPending&&!savePending,pauseAllQueued,hasBatchTail:activeBatchTail.size>0});
}
async function loadJobs(){
  const request=++historyRequest,revision=queueRevision,{jobs:rows}=await window.personal.jobs();
  if(request!==historyRequest)return;
  const present=new Set(rows.map(row=>row.id));
  for(const id of jobs.keys())if(!present.has(id)&&!(jobRevision.get(id)>revision)){
    // A live save result may arrive before durable history lists it.
    if(jobRevision.has(id))jobs.get(id).actions=[];
    else{jobs.delete(id);selectedJobs.delete(id)}
  }
  for(const row of rows){
    const live=jobs.get(row.id);
    if(jobRevision.get(row.id)>revision){
      const mergedActions=live.actions?.length?live.actions:(row.state===live.state?row.actions??[]:[]);
      jobs.set(row.id,{...row,...live,actions:mergedActions});
    }
    else if(row.state==='Claimed'&&['Transferring','Verifying','Pausing','Restoring'].includes(live?.state))jobs.set(row.id,{...row,...live,actions:row.actions??[]});
    else if(row.state===live?.state&&row.bytes===live.bytes)jobs.set(row.id,{...row,sampled:live.sampled,rate:live.rate});
    else jobs.set(row.id,row);
  }
  if(!jobs.has(footerId))footerId=rows.at(-1)?.id;
  paintJobs();
}
async function saveOriginal(ids,notice,selectionCurrent=()=>true,selectionSignal){
  const page=pageToken,batch=Array.isArray(ids)&&ids.length>1;
  const report=text=>{if(page===pageToken){notice.textContent=text;message.textContent=text}};
  const reviewLife=batch?new AbortController():null;
  if(reviewLife){activeSaveReview?.abort();activeSaveReview=reviewLife}
  const signal=reviewLife&&AbortSignal.any([reviewLife.signal,selectionSignal]);
  const current=()=>page===pageToken&&!signal?.aborted&&selectionCurrent();
  let token,started=false;
  const saving=()=>{started=true;++savePending;photoPrefetch.clear();paintJobs();report(batch?'Saving originals...':'Saving original...')};
  try{
    // Only the legacy unbound source needs a socket handoff.
    if(batch)report(`Checking ${ids.length} selected files...`);else saving();
    await handoffToImporter();
    if(batch&&!current())throw Error('Selection changed. Review again.');
    let result;
    if(batch){
      const onAbort=()=>void window.personal?.cancelSaveReview?.().catch(()=>{});
      signal?.addEventListener('abort',onAbort,{once:true});
      let review;
      try{
        review=await window.personal.saveReview(ids);
      }finally{
        signal?.removeEventListener('abort',onAbort);
      }
      token=review.token;
      if(!current())throw Error('Selection changed. Review again.');
      report('');
      const chosen=await chooseSaveOriginals(review,signal,{resolveFile:cameraFileForName});
      if(!current())throw Error('Selection changed. Review again.');
      if(!chosen)return;
      const consent=token;token=null;
      if(activeSaveReview===reviewLife)activeSaveReview=undefined;
      saving();
      result=await window.personal.saveDecision(consent,chosen);
    }else result=await window.personal.save(Array.isArray(ids)?ids[0]:ids);
    applySavedFavoriteProofs(result);
    if(!batch&&result?.id!=null&&(result.state==='Transfer paused'||result.state==='Paused')&&page===pageToken){
      try{await loadJobs()}catch{}
      const wantResume=await confirmResumePaused(result.name);
      if(wantResume&&page===pageToken){
        report('Resuming download...');
        const jobId=result.id;
        if(result.state==='Transfer paused')void run('resume-transfer',[jobId]);
        else{await run('resume',[jobId]);void run('run',[jobId])}
        return;
      }
    }
    report(batchReport(result));
  }catch(error){
    if(batch&&!started&&reviewLife?.signal.aborted){if(page===pageToken&&activeSaveReview===reviewLife)report('')}
    else if(batch&&!started&&selectionSignal?.aborted)report('Selection changed. Review again.');
    else report('Save failed: '+failure(error.message.replace(/^Error invoking remote method '[^']+': Error: /,'')));
  }
  finally{
    if(token)await window.personal.saveDecision(token,null).catch(()=>{}); // Never turn dismissal into confirmation.
    if(reviewLife&&activeSaveReview===reviewLife)activeSaveReview=undefined;
    if(started){--savePending;try{await loadJobs()}catch(e){report(e.message)}paintJobs();drainPendingResumes();if(!workerPending&&!savePending)stripTabHooks?.onTransferIdle?.()}
  }
}
window.personal?.onProgress(j=>{
  if(j?.id==null||!j.state||j.state==='Already saved')return;
  const activeFooter=jobs.get(footerId);
  if(j.state!=='Queued'||!activeFooter||!['Transferring','Verifying'].includes(activeFooter.state))footerId=j.id;
  jobRevision.set(j.id,++queueRevision);
  const row=progressJob(jobs.get(j.id),j,performance.now());jobs.set(j.id,row);
  clearTimeout(expiry.get(j.id));expiry.delete(j.id);
  if(row.rate>0)expiry.set(j.id,setTimeout(()=>{expiry.delete(j.id);paintJobs()},staleMs+1));
  paintJobs();
});
if(window.personal?.jobs)loadJobs().catch(e=>{queueLink.textContent='Downloads  >  History unavailable';queueLink.title=e.message});
function populate(items, local, root) {
  files.clear(); const grid = $('.file-rows');
  for (const file of items) {
    const id = file.id ?? (file.webkitRelativePath || file.name);
    if (!/\.(mp4|jpe?g)$/i.test(file.name) || files.has(id)) continue;
    files.set(id,file);
  }
  const save=article.querySelector('[data-save]');
  let saveSelection;
  if(save&&!local&&window.personal){
    const notice=document.createElement('span');notice.setAttribute('role','status');save.after(notice);
    saveSelection=(ids,current,signal)=>saveOriginal(ids,notice,current,signal);
  }
  const key=local?'folder:'+root:'camera';
  const snapshot=fillRows(grid,files,(id,watch,reviewFile)=>openClip(id,local,watch,reviewFile),saveSelection,contexts.get(key),local?(()=>gallery(true)):(()=>gallery(false)),openDownload);
  captureGallery=()=>contexts.set(key,snapshot());
  message.textContent = files.size ? '' : 'No media files';
}
async function bindGalleryFolder(token,ready) {
  const current = () => pageToken === token;
  const retry = text => {message.textContent=text+' ';button('Retry',()=>gallery(true),message)};
  try {
    const path=(await window.luna.getSettings()).personalGalleryFolder;
    if(!current())return;
    if(!path)throw Error('Missing PC/NAS folder');
    $('#path').textContent=path;
    try {
      const list=await window.luna.listExportFiles(path);
      if(!current())return;
      populate(list,true,path);
    } catch {if(current())retry('Folder unavailable.');return}
    ready(path);
  } catch {if(current()){$('#path').textContent='No folder selected';retry('Could not read folder settings.')}}
}
async function handoffToImporter(){
  if(window.personal?.connect)return;
  await window.luna.cameraSource.disconnect({mode:'wireless',deviceId:'luna-ultra',host:'192.168.42.1'});
}
function applySavedFavoriteProofs(result){
  const items=Array.isArray(result?.results)?result.results:result?[result]:[];
  const isCamera=document.body.dataset.gallery!=='folder';
  for(const item of items){
    const proof=item?.favoriteSource;
    if(!proof?.source||!proof?.serial)continue;
    for(const map of [cameraFiles,files]){
      for(const [id,f] of map){
        if(f.href!==proof.source||f.cameraSerial!==proof.serial)continue;
        f.favoriteSource=proof;
        if(isCamera&&map===files){
          for(const row of article.querySelectorAll('[data-clip]'))if(row.dataset.clip===id){
            const heart=row.querySelector('.heart');if(heart)bindHeart(heart,f,false);
          }
        }
      }
    }
  }
}
async function submitOrder(kind,snapshot,names){
  photoPrefetch.clear();
  ++savePending;paintJobs();
  try{
    await handoffToImporter();
    const result=await window.personal.order(kind,{root:snapshot.root,version:snapshot.version},names);
    applySavedFavoriteProofs(result);
    return result;
  }finally{
    --savePending;
    try{await loadJobs()}catch{}
    paintJobs();drainPendingResumes();if(!workerPending&&!savePending)stripTabHooks?.onTransferIdle?.();
  }
}
async function bindImportActions(path,token,valid,statusEl){
  const download=article.querySelector('[data-import-action="download"]');
  const inspect=article.querySelector('[data-import-action="inspect"]');
  const restore=article.querySelector('[data-import-action="restore"]');
  const snapshot=await window.personal.inspect();if(!valid())return;
  if(snapshot.root!==path)throw Error('PC/NAS folder changed');
  const {newNames,restoreNames,recycleBinNames=[],summary}=snapshot;
  const recycleSet=new Set(Array.isArray(recycleBinNames)?recycleBinNames:[]);
  download.lastChild.textContent=`Download new (${newNames.length})`;
  restore.textContent=`Restore deleted (${restoreNames.length})`;
  restore.setAttribute('aria-label',`Restore deleted before (${restoreNames.length})`);
  restore.title=recycleSet.size
    ?`${recycleSet.size} of ${restoreNames.length} found in Windows Recycle Bin (instant); others re-download from camera.`
    :'Review removed clips to re-download from camera.';
  download.disabled=!newNames.length;
  inspect.hidden=!newNames.length;
  inspect.disabled=!newNames.length;
  restore.disabled=!restoreNames.length;
  if(statusEl){
    const info=formatImportSummary({newNames,restoreNames,summary,cameraTotalFallback:cameraFiles.size});
    statusEl.dataset.tone=info.tone;
    statusEl.textContent=info.text;
    statusEl.hidden=false;
  }
  const submit=async(kind,names)=>{
    if(!valid())return;
    download.disabled=inspect.disabled=restore.disabled=true;
    let report;try{const result=await submitOrder(kind,snapshot,names);report=batchReport(result)}catch(e){report=e.message}
    if(token===pageToken){const next=pageToken+1;await gallery(true);if(pageToken===next&&report)message.textContent=report}
  };
  download.onclick=()=>submit('new',newNames);
  inspect.onclick=()=>review('new',newNames,submit);restore.onclick=()=>review('restore',restoreNames,submit,recycleSet);
}
function cameraFileForName(name){
  const list=[...cameraFiles.values()];
  return list.find(f=>f.href==='/storage_internal/DCIM/Camera01/'+name)||list.find(f=>f.name===name);
}
async function showPendingCameraDelete(head,valid,onRefresh){
  if(!window.personal?.cameraDeleteCheck)return;
  let result;
  try{result=await window.personal.cameraDeleteCheck()}catch{return}
  if(!valid()||!result?.found)return;
  const existing=article.querySelector('.camera-delete-recovery');existing?.remove();
  const panel=document.createElement('section');panel.className='panel camera-delete-recovery';panel.setAttribute('role','status');
  const title=document.createElement('b'),list=document.createElement('ul'),actions=document.createElement('div');
  const paint=res=>{
    title.textContent=`Previous camera deletion: ${res.state}`;
    list.replaceChildren();
    for(const r of res.rows??[]){const li=document.createElement('li');li.textContent=`${r.path}: ${r.status}`;list.append(li)}
    actions.replaceChildren();
    const check=button('Check again',async()=>{
      check.disabled=true;
      try{
        const next=await window.personal.cameraDeleteCheck(res.journalId);
        if(!valid())return;
        if(next?.found){paint(next);if(!next.pending)onRefresh?.()}else panel.remove();
      }catch{if(valid())check.disabled=false}
    },actions);
    if(!res.pending&&window.personal?.cameraDeleteDismiss){
      button('Dismiss',async()=>{
        await window.personal.cameraDeleteDismiss(res.journalId).catch(()=>{});
        panel.remove();
      },actions);
    }
  };
  panel.append(title,list,actions);if(head)head.after(panel);else article.prepend(panel);paint(result);
}
function review(kind,names,submit,recycleSet){
  reviewCandidates(kind,names.map(cameraFileForName).filter(Boolean),submit,openClip,{recycleSet});
}
async function gallery(local,explicit=false) {
  leaveGallery();
  setActiveTab(local?'folder':'camera');
  showingJobs=false;for(const b of [downloads,shooting,webcam,settings])b.classList.remove('active');
  const token = ++pageToken; files.clear();
  document.body.classList.toggle('camera-gallery',!local); document.body.dataset.gallery = local ? 'folder' : 'camera';
  camera.classList.toggle('active',!local); folder.classList.toggle('active',local);
  $('#title').textContent = local ? folder.textContent : camera.textContent;
  message.textContent = '';
  if (local) {
    const head=installGallery(article,true);
    const path=$('#path');path.textContent='Reading folder...';
    const panel=$('.panel'),choices=panel.querySelectorAll('[data-import-action]'),meta=panel.querySelector('.folder-meta')??panel.querySelector('b');
    const download=panel.querySelector('[data-import-action="download"]');
    const inspect=panel.querySelector('[data-import-action="inspect"]');
    const restore=panel.querySelector('[data-import-action="restore"]');
    const statusEl=panel.querySelector('.folder-import-status');
    if(meta.classList?.contains('folder-meta'))meta.append(path);else{meta.textContent='PC/NAS media folder';meta.after(path)}
    head.querySelector('h1').after(panel);
    let root,inspectionState='idle',inspectionReq=0,lastInspectError='';
    const resetOffline=()=>{
      ++inspectionReq;
      inspectionState='idle';
      if(statusEl){statusEl.hidden=true;statusEl.replaceChildren();delete statusEl.dataset.tone}
      inspect.hidden=false;
      for(const b of choices)b.disabled=true;
      download.lastChild.textContent='Download new files';
      restore.textContent='Restore deleted';
      restore.setAttribute('aria-label','Restore deleted before');
      restore.title='Restore removed clips from Windows Recycle Bin (instant) or re-download from camera.';
      download.onclick=inspect.onclick=restore.onclick=null;
      if(lastInspectError&&message.textContent===lastInspectError)message.textContent='';
      lastInspectError='';
    };
    const runInspection=()=>{
      if(!cameraAvailable||!root||pageToken!==token)return;
      inspectionState='pending';
      const req=++inspectionReq;
      const valid=()=>pageToken===token&&inspectionReq===req&&cameraAvailable;
      inspect.hidden=false;
      for(const b of choices)b.disabled=true;
      if(statusEl){
        statusEl.dataset.tone='checking';
        statusEl.textContent='Checking camera for new files...';
        statusEl.hidden=false;
      }
      bindImportActions(root,token,valid,statusEl).then(()=>{
        if(!valid())return;
        inspectionState='ready';
        if(lastInspectError&&message.textContent===lastInspectError)message.textContent='';
        lastInspectError='';
      }).catch(e=>{
        if(!valid())return;
        inspectionState='failed';
        const friendly=e.message.replace(/^Error invoking remote method '[^']+': Error: /,'');
        lastInspectError=friendly;
        message.textContent=friendly;
        inspect.hidden=false;
        inspect.disabled=true;
        if(statusEl){
          statusEl.dataset.tone='error';
          statusEl.replaceChildren(`Could not check camera: ${friendly} `);
          const retryBtn=document.createElement('button');
          retryBtn.type='button';
          retryBtn.className='folder-retry-btn';
          retryBtn.textContent='Retry';
          retryBtn.onclick=()=>runInspection();
          statusEl.append(retryBtn);
          statusEl.hidden=false;
        }
      });
    };
    stripTabHooks={
      onStateChange:state=>{
        panel.dataset.state=state;
        if(!cameraAvailable)resetOffline();
        else if(root&&inspectionState==='idle')runInspection();
      },
      onTransferIdle:()=>{
        if(cameraAvailable&&root&&inspectionState==='failed')runInspection();
      },
    };
    repaintGlobalStrip();
    return bindGalleryFolder(token,p=>{root=p;repaintGlobalStrip()});
  }
  if(isLiveBusy()){
    const w=liveStatus?.webcamActive===true;
    const s=liveStatus?.shootingActive===true;
    const targetTab=w?'webcam':s?'shooting':'webcam';
    const tabLabel=w?'Webcam':'Shooting';
    article.innerHTML=`<section class="camera-start"><img class="camera-start-art" alt="" aria-hidden="true"><h1>Camera Gallery</h1><p role="status">Live camera session is active. Stop Live to browse Camera Gallery.</p><button type="button" class="primary">Return to ${tabLabel}</button></section>`;
    article.querySelector('.camera-start-art').src=new URL('./luna-camera-mark.svg',import.meta.url).href;
    article.querySelector('button').onclick=()=>(targetTab==='webcam'?webcam:shooting).click();
    repaintGlobalStrip();
    return;
  }
  if(explicit){disconnected=false;hadConnectionDrop=false}
  const starting=startupRead,retained=galleryLease,id=starting?.id??retained??crypto.randomUUID();
  const cancelPending=()=>{++pageToken;disconnected=true;hadConnectionDrop=false;cameraView=undefined;releaseGalleryLease();cancelConnection();prompt('Camera offline',false).focus()};
  function prompt(text,busy){
    captureGallery?.();captureGallery=null;files.clear();clearTimeout(telemetryExpiry);
    article.innerHTML='<section class="camera-start"><img class="camera-start-art" alt="" aria-hidden="true"><h1>Camera Gallery</h1><p role="status"></p><button></button></section>';
    article.querySelector('.camera-start-art').src=new URL('./luna-camera-mark.svg',import.meta.url).href;
    article.querySelector('p').textContent=text;const b=article.querySelector('button');b.textContent=busy?'Cancel':'Connect camera';b.className=busy?'':'primary';
    b.onclick=busy?cancelPending:()=>gallery(false,true);
    stripTabHooks=busy?{onCancelPending:cancelPending}:null;
    repaintGlobalStrip();
    return b;
  }
  prompt('Connecting',true);
  try {
    if (!window.luna) throw Error('Desktop connection unavailable');
    let items;
    if(starting)items=await starting.result;
    else if(retained&&!retryNumber){try{items=await currentCatalog(id)}catch(e){if(!retryNumber)throw e}}
    else if(retained)items=undefined;
    else if(disconnected)items=null;
    else {await stopping;if(pageToken!==token)return;pendingConnection=id;repaintGlobalStrip();items=await (window.personal?.connect ? window.personal.connect(id) : window.luna.listFiles())}
    if(pageToken!==token)return;
    pendingConnection=undefined;repaintGlobalStrip();
    if(items===null){prompt('Camera offline',false);return}
    const offline=()=>{
      disconnected=true;hadConnectionDrop=false;releaseGalleryLease();prompt('Camera offline',false);
    };
    const connected=fresh=>{
      const head=installGallery(article,false);
      populate(Array.isArray(fresh)?fresh:fresh.files,false);rememberCamera(fresh);
      stripTabHooks={onDisconnect:()=>{++pageToken;offline()}};
      repaintGlobalStrip();
      void showPendingCameraDelete(head,()=>pageToken===token&&document.body.dataset.gallery==='camera',()=>gallery(false));
    };
    cameraView={connected,offline,waiting:attempt=>prompt(`Reconnecting (${attempt}/3)`,true)};
    if(!starting&&!retained&&window.personal?.connect)retainGallery(id);
    if(retryNumber){cameraView.waiting(retryNumber);return}connected(items);
    try{if(cameraFiles.size&&(await window.luna.getSettings()).personalAutoNew===true&&pageToken===token){
       const snapshot=await window.personal.inspect();if(pageToken===token&&cameraAvailable&&snapshot.auto&&snapshot.newNames.length)await submitOrder('auto',snapshot,snapshot.newNames);
    }}catch(e){if(pageToken===token)message.textContent=e.message.replace(/^Error invoking remote method '[^']+': Error: /,'')}
  } catch(error) { if (pageToken === token) {pendingConnection=undefined;releaseGalleryLease();prompt('Camera unavailable',false);message.textContent=error.message.replace(/^Error invoking remote method '[^']+': Error: /,'')} }
}
async function openClip(id, local, watch, reviewFile, candidateWatches) {
  const token = ++previewToken;let file = reviewFile??files.get(id); origin = watch;
  dlg.clipLifetime?.abort();
  const lifetime=dlg.clipLifetime=new AbortController(),signal=lifetime.signal;
  dlg.addEventListener('close',()=>lifetime.abort(),{once:true,signal});
  signal.addEventListener('abort',()=>{if(objectUrl)URL.revokeObjectURL(objectUrl);objectUrl=null},{once:true});
  viewerLayout(dlg,file,watch,local);
  dlg.dataset.source = local ? 'folder' : 'camera'; dlg.querySelector('b').textContent = file.name; dlg.querySelector('.dismiss').onclick=()=>dlg.close();
  if(!dlg.open)dlg.showModal();signal.addEventListener('abort',installPlayer(dlg),{once:true});const detail = dlg.querySelector('p');
  const alive=()=>!signal.aborted&&dlg.open&&token===previewToken,callbacks={};
  let popup,lost=false;
  callbacks.ready=()=>{popup?.remove();popup=null};
  if(!local){
    const session={lost(){if(!alive()||lost)return;lost=true;photoPrefetch.clear();callbacks.suspend?.();
      popup?.remove();popup=document.createElement('section');popup.setAttribute('role','alert');popup.className='video-status';popup.textContent='Camera connection lost. ';dlg.querySelector('.view').append(popup);
      const retry=button('Reconnect',()=>{if(recovery)recovery.retryNow();else void gallery(false,true)},popup);popup.style.pointerEvents='auto';retry.focus();
    },connected(rows){if(!lost||!alive())return;lost=false;
      const matches=rows.filter(f=>f.cameraSerial===file.cameraSerial&&f.storageId===file.storageId&&f.id===file.id&&f.name===file.name&&f.sourceUrl===file.sourceUrl);
      if(matches.length!==1){callbacks.ready();detail.textContent=rows.some(f=>f.cameraSerial!==file.cameraSerial)?'Camera changed':'File not found on camera';return}
      file=matches[0];popup.textContent='Opening file';void callbacks.retry?.();
    }};viewerSession=session;signal.addEventListener('abort',()=>{if(viewerSession===session)viewerSession=null},{once:true});
  }
  const deleteAction=dlg.querySelector('.clip-delete');
  if(local&&file.deleteKey){bindLocalDelete(deleteAction,()=>alive()?[file]:[],async()=>{
      // Use the viewer's play order, then resolve neighbors against the refreshed gallery.
      const candidates=position<0?[]:[...watches.slice(position+1),...watches.slice(0,position).reverse()].map(b=>b.closest('[data-clip]').dataset.clip);
      await gallery(true);
      if(!dlg.open||token!==previewToken)return;
      const visible=new Map([...article.querySelectorAll('[data-clip]:not([hidden]) .watch')].filter(b=>b.checkVisibility({visibilityProperty:true})).map(b=>[b.closest('[data-clip]').dataset.clip,b]));
      const next=candidates.find(id=>visible.has(id));
      if(next!==undefined)visible.get(next).click();else dlg.close();
    })();
  }else if(!local&&!reviewFile)bindCameraClipDelete(deleteAction,()=>file,dlg,signal,openDownload,()=>gallery(false));
  if(!deleteAction.disabled)dlg.addEventListener('keydown',e=>deleteShortcut(e,deleteAction),{signal});
  const watches=candidateWatches??(reviewFile?[]:[...article.querySelectorAll('[data-clip]:not([hidden]) .watch')].filter(el=>el.checkVisibility({visibilityProperty:true}))),position=watches.indexOf(watch);
  for(const [step,selector] of [[-1,'.edge-skip.prev,[aria-label="Previous clip"]'],[1,'.edge-skip.next,[aria-label="Next clip"]']])for(const b of dlg.querySelectorAll(selector)){const next=watches[position+step];b.disabled=!next;b.onclick=()=>next?.click()}
  if(!reviewFile&&!local&&window.personal){
    const pane=dlg.querySelector('.metadata-pane'),notice=document.createElement('p');notice.setAttribute('role','status');
    const save=button('Save original',async()=>{save.disabled=true;try{await saveOriginal(file.id,notice)}finally{save.disabled=false}},pane);pane.append(notice);
  }
  if(/\.mp4$/i.test(file.name)){
    const resolve=async quality=>{
      if(local&&file instanceof File)return {source:objectUrl=URL.createObjectURL(file),cachedPath:file.name};
      const result=await window.luna.previewFile(file,[],quality);
      const {source}=result,url=new URL(source);
      if(!local&&(quality==='original'||quality==='proxy')&&url.protocol==='luna-preview:'&&url.host==='media'&&
        /^\/[^/]+$/.test(url.pathname)&&source===`luna-preview://media${url.pathname}`){
        return {...result,release:()=>Promise.resolve(window.personal?.releasePreview?.(source)).catch(()=>{})};
      }
      if(!result.cachedPath||url.protocol!=='file:')throw Error('No playable file');return result;
    };
    const videoDone=showVideo(dlg,file,!local&&file.verifiedPreviewPair===true,resolve,alive,signal,callbacks);
    void showCaptureMetadata(dlg,file,alive);
    return videoDone;
  }
  const dock=dlg.querySelector('.dock'),view=dlg.querySelector('.view');
  dock.hidden=false;dock.style.display='';dock.classList.add('photo-mode');
  view.classList.remove('video-surface');view.classList.add('photo-surface');view.style.aspectRatio='';
  dlg._syncZoomLabel?.();
  dlg.querySelector('.viewer-hints').textContent='Up/Down: prev/next · Double-click: zoom 200% · Scroll: zoom · F: fullscreen · S: select · H: favorite';
  const photoCacheKey=targetFile=>!targetFile||!targetFile.id||!/\.jpe?g$/i.test(targetFile.name)
    ?null
    :`${targetFile.cameraSerial??''}|${targetFile.id}|${targetFile.sourceUrl??''}`;
  async function loadOwnedCameraPhoto(targetFile,predecodeDataUrl=false){
    const reply=await window.personal.viewerPhoto(targetFile.id);
    if(typeof reply==='string'){
      const raw=atob(reply),bytes=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
      if(!validBytes(targetFile.bytes))targetFile.bytes=bytes.byteLength;
      const source='data:image/jpeg;base64,'+reply;
      if(predecodeDataUrl&&source.startsWith('data:')){
        await new Promise(resolve=>{const img=new Image();img.onload=img.onerror=()=>resolve();img.src=source});
      }
      return {source,photoBytes:bytes,size:bytes.byteLength,streamed:false};
    }
    if(reply&&typeof reply==='object'&&typeof reply.source==='string'&&/^luna-preview:\/\/media\/[^/]+$/.test(reply.source)){
      if(!validBytes(targetFile.bytes)&&validBytes(reply.size))targetFile.bytes=reply.size;
      return {source:reply.source,photoBytes:null,size:validBytes(reply.size)?reply.size:null,streamed:true};
    }
    throw Error('Camera preview changed');
  }
  let photoRevision=0,photoRetry,photoRelease=null;
  const releasePhotoStream=()=>{const done=photoRelease;photoRelease=null;return done?done():Promise.resolve(undefined)};
  signal.addEventListener('abort',()=>{void releasePhotoStream()},{once:true});
  callbacks.suspend=()=>{photoRevision++;void releasePhotoStream();photoRetry?.remove();photoRetry=null;dlg.querySelector('.view img')?.remove()};
  function showPhotoError(text){
    detail.textContent=text;
    photoRetry?.remove();
    photoRetry=document.createElement('div');photoRetry.className='video-status';photoRetry.setAttribute('role','alert');photoRetry.style.pointerEvents='auto';
    photoRetry.append(text,' ');
    button('Retry',()=>{if(alive()&&!lost){dlg.querySelector('.view')?.focus({preventScroll:true});void photo()}},photoRetry);
    dlg.querySelector('.view').append(photoRetry);
  }
  async function photo(){const rev=++photoRevision,current=()=>alive()&&photoRevision===rev;
    void releasePhotoStream();photoRetry?.remove();photoRetry=null;dlg.querySelector('.view img')?.remove();
  try {
    const owned=!local&&window.personal?.viewerPhoto&&/\.jpe?g$/i.test(file.name);
    let photoBytes=null;
    let result;
    if(owned){
      const cacheKey=photoCacheKey(file);
      const cached=cacheKey?photoPrefetch.take(cacheKey):{hit:false};
      const entry=cached.hit?(cached.promise?await cached.promise:cached.value):await loadOwnedCameraPhoto(file,false);
      if(!current()){releaseStreamEntry(entry);return}
      if(!validBytes(file.bytes)&&validBytes(entry.size))file.bytes=entry.size;
      photoBytes=entry.photoBytes;
      if(entry.streamed){
        result={source:entry.source,cachedPath:file.name,streamed:true};
        photoRelease=()=>Promise.resolve(window.personal?.releasePreview?.(entry.source)).catch(()=>undefined);
      }else{
        result={source:entry.source,cachedPath:file.name};
      }
    }else result=local && file instanceof File ? {source: objectUrl = URL.createObjectURL(file), cachedPath:file.name} : await window.luna.previewFile(file, [...(reviewFile?cameraFiles:files).values()]);
    if (!current()) { void releasePhotoStream(); return; }
    const srcUrl=new URL(result.source);
    const streamedPhoto=!local&&srcUrl.protocol==='luna-preview:'&&srcUrl.host==='media'&&/^\/[^/]+$/.test(srcUrl.pathname)&&result.source===`luna-preview://media${srcUrl.pathname}`;
    if(streamedPhoto&&!photoRelease)photoRelease=()=>Promise.resolve(window.personal?.releasePreview?.(result.source)).catch(()=>undefined);
    if (!streamedPhoto && (!result.cachedPath || !(owned||local || srcUrl.protocol === 'file:'))) throw Error('No playable file');
    const media = document.createElement('img');
    dlg.querySelectorAll('.photo-fields').forEach(el=>el.remove());
    const metadata=dlg.querySelector('.metadata-pane'),fields=document.createElement('dl'),heading=document.createElement('h4');heading.textContent='File';metadata.insertBefore(heading,detail);metadata.insertBefore(fields,detail);
    const field=(key,value)=>{if(value==null||value==='')return;const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=key;dd.textContent=value;if(key==='Size')dd.className='file-size-dd';fields.append(dt,dd)};
    field('Name',file.name);field('Format',file.name.split('.').pop().toUpperCase());field('Size',formatSize(file.bytes??file.size));field('Source',(result.cachedPath||result.fileName||file.name).split(/[\\/]/).pop());
    heading.className=fields.className='photo-fields';
    const canPrefetch=()=>current()&&!lost&&!local&&!reviewFile&&cameraAvailable&&!isTransferActive()&&typeof window.personal?.viewerPhoto==='function';
    const scheduleNeighbor=step=>{
      if(position<0||!canPrefetch())return Promise.resolve(false);
      const neighborId=watches[position+step]?.closest?.('[data-clip]')?.dataset?.clip;
      const neighborFile=neighborId!=null?files.get(neighborId):null;
      const key=photoCacheKey(neighborFile);
      if(!key)return Promise.resolve(false);
      return photoPrefetch.schedule(key,()=>loadOwnedCameraPhoto(neighborFile,true),canPrefetch);
    };
    media.onload=()=>{
      if(!current())return;
      detail.textContent='';callbacks.ready();
      if(position>=0&&canPrefetch())void scheduleNeighbor(1).then(()=>{if(canPrefetch())void scheduleNeighbor(-1)});
    };
    media.onerror=async()=>{const reason=await releasePhotoStream();if(current()){media.remove();callbacks.ready();showPhotoError(reason?previewFailure(reason):'Cannot decode this file')}};
    bindTransport(dlg,media);media.src=result.source;
    void showCaptureMetadata(dlg,file,current,photoBytes);
  } catch(error) { void releasePhotoStream(); if(current()){callbacks.ready();showPhotoError(previewFailure(error))} }
  }callbacks.retry=photo;await photo();
}
dlg.addEventListener('close',()=>{ ++previewToken; photoPrefetch.clear(); dlg.replaceChildren(); if(objectUrl) URL.revokeObjectURL(objectUrl); objectUrl=null; origin?.focus({preventScroll:true}); });
// M01: backdrop click closes only the topmost open <dialog>; drag from inside out never closes it.
{
  let backdropTarget=null;
  const outside=(d,e)=>{const r=d.getBoundingClientRect();return e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom};
  document.addEventListener('pointerdown',e=>{
    backdropTarget=e.button===0&&e.target instanceof HTMLDialogElement&&e.target.open&&outside(e.target,e)?e.target:null;
  },true);
  document.addEventListener('pointerup',e=>{
    const d=backdropTarget;backdropTarget=null;
    if(!d||!d.open||e.target!==d||!outside(d,e))return;
    if(document.fullscreenElement||d.querySelector('.player:fullscreen'))return;
    if(d.dispatchEvent(new Event('cancel',{cancelable:true}))&&d.open)d.close();
  },true);
}
startFileSession();
gallery(previousPage?.folder===true);
// Release the upstream startup window as soon as the personal UI is mounted.
window.luna?.startupReady?.();
