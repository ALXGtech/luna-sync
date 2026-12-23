// Non-React counterpart of MediaCard/ThumbImage. Reuse the pinned IPC fanout
// and replay cache. cacheFile falls back to sourceUrl if a proxy fails, so
// never give it a remote video original when requesting gallery artwork.
import {subscribeThumbnailReady,latestThumbnailReady,invalidateThumbnailReady} from './src/lib/thumbnailReady.ts';

function cacheSource(file,local) {
  const src=(local && file.localPath) || file.sourceUrl;
  if (/^(file:\/\/|[a-z]:[\\/]|\\\\|\/(?!\/))/i.test(src)) return src;
  if(file.kind==='image'&&/\.jpe?g$/i.test(file.name)){
    try{const u=new URL(src);if(/^https?:$/.test(u.protocol)&&!u.username&&!u.password&&decodeURIComponent(u.pathname.split('/').pop())===file.name)return u.href}catch{/* No usable camera photo URL. */}
  }
  if (!file.verifiedPreviewPair || !file.previewUrl) return null;
  try {
    const proxy=new URL(file.previewUrl), original=new URL(src);
    if (/^https?:$/.test(proxy.protocol) && proxy.origin===original.origin && /\.lrv$/i.test(proxy.searchParams.get('path') || proxy.pathname)) return proxy.href;
  } catch { /* Incomplete catalog row. */ }
  return null;
}

function imageSource(src,file) {
  if (typeof src!=='string') return null;
  if (/^(?:file:\/\/|data:image\/(?:png|jpeg|webp);base64,)/i.test(src)) return src;
  try {
    const u=new URL(src);
    if (/^https?:$/.test(u.protocol) && u.origin===new URL(file.sourceUrl).origin && /\.(?:jpe?g|png|webp|scr|thm)$/i.test(u.searchParams.get('path')||u.pathname) && src!==file.sourceUrl) return src;
  } catch { /* Not a thumbnail URL. */ }
  return null;
}

export function thumbnailRows(grid,signal,{local=document.body.dataset.gallery==='folder',allowFetch=true}={}) {
  const cells=new Map(),bySource=new Map(),requested=new Set();
  function paint(cell,src) {
    if (!src || !cell.visible || !grid.contains(cell.el) || !grid.isConnected || signal.aborted || cell.src===src) return;
    cell.src=src;
    const img=new Image();img.alt='';img.style.cssText='width:100%;height:100%;object-fit:cover';
    img.onload=()=>{if (!signal.aborted && cell.el.isConnected && cell.src===src) cell.el.replaceChildren(img)};
    img.onerror=()=>{if (cell.src!==src || signal.aborted || !cell.el.isConnected) return;invalidateThumbnailReady(cell.key);cell.direct=null;cell.src=null;request(cell)};
    img.src=src;
  }
  function request(cell) {
    if (!allowFetch || !cell.key || requested.has(cell.key) || !window.luna?.cacheFile) return;
    requested.add(cell.key);window.luna.cacheFile({sourceUrl:cell.key}).catch(()=>{});
  }
  function fromCache(cell,event) {
    if (!event || !cell.visible || !grid.contains(cell.el) || signal.aborted) return null;
    cell.setDuration?.(event.duration);
    return imageSource(event.thumbnailUrl,cell.file);
  }
  const off=window.luna?.onThumbnailReady && subscribeThumbnailReady(event=>{
    for (const cell of bySource.get(event.fileId)??[]) paint(cell,fromCache(cell,event));
  });
  const observer=new IntersectionObserver(entries=>{
    for (const {target,isIntersecting} of entries) {
      const cell=cells.get(target);cell.visible=isIntersecting;
      if (!isIntersecting || signal.aborted || !target.isConnected) continue;
      const latest=latestThumbnailReady(cell.key);
      const cached=fromCache(cell,latest);
      const src=cell.direct || cached;
      if (src) {
        paint(cell,src);
        if (cell.direct && !latest && cell.setDuration) request(cell);
      } else {
        request(cell);
      }
    }
  },{root:grid.closest('article')});
  signal.addEventListener('abort',()=>{observer.disconnect();off?.()},{once:true});
  return (el,file,setDuration)=>{
    const key=cacheSource(file,local),cell={el,file,key,setDuration,direct:imageSource(file.thumbnailUrl,file)||imageSource(file.sourceUrl?.startsWith('data:')?file.sourceUrl:null,file)};
    cells.set(el,cell);if(key){if(!bySource.has(key))bySource.set(key,[]);bySource.get(key).push(cell)}observer.observe(el);
  };
}
