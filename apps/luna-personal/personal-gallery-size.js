export const validBytes = n => Number.isSafeInteger(n) && n >= 0;
export function compareSizes(a,b,dir) {
  if (!validBytes(a)) return validBytes(b) ? 1 : 0;
  return validBytes(b) ? dir*(a-b) : -1;
}
export function formatSize(n) {
  if (!validBytes(n)) return 'Unavailable';
  if (n > 0 && n < 10000) return '<0.01 MB';
  const gb = n >= 1e9;
  return `${Number((n / (gb ? 1e9 : 1e6)).toFixed(2))} ${gb ? 'GB' : 'MB'}`;
}

export function observeSizes(rows, signal, lookup, sorted) {
  const visible = new Set(), pending = new Map();
  let active = 0;
  const observer = new IntersectionObserver(entries => {
    for (const {target,isIntersecting} of entries) {
      if (isIntersecting && pending.has(target)) visible.add(target); else visible.delete(target);
    }
    pump();
  });
  function pump() {
    while (!signal.aborted && active < 2 && visible.size) {
      const el = visible.values().next().value, row = pending.get(el);
      visible.delete(el);
      if (!el.isConnected || el.hidden) continue;
      pending.delete(el); observer.unobserve(el); active++;
      resolve(row).finally(() => { active--; pump(); });
    }
  }
  async function resolve(row) {
    let bytes;
    try { bytes = await lookup(row.id, row.f.sizeCatalog); } catch { /* unavailable */ }
    if (signal.aborted || !row.el.isConnected) return;
    row.size.textContent = formatSize(bytes);
    if (validBytes(bytes)) { row.bytes = bytes; row.f.bytes = bytes; sorted(); }
  }
  for (const row of rows) {
    if (validBytes(row.bytes) || !lookup || !row.f.sizeCatalog) continue;
    row.size.textContent = 'Pending'; pending.set(row.el,row); observer.observe(row.el);
  }
  signal.addEventListener('abort', () => { observer.disconnect(); pending.clear(); visible.clear(); }, {once:true});
}
