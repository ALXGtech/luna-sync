// Extracted from Luna AI Cut; see third-party/luna-ai-cut/ORIGIN.md.
const INDEX_RE = /<a href="(?<href>[^"]+)">(?<name>[^<]+)<\/a>\s+(?<date>\d{2}-[A-Za-z]{3}-\d{4})\s+(?<time>\d{2}:\d{2})\s+(?<size>\S+)/gi;
export function eligible(name:string) { return /^VID_[A-Za-z0-9_-]+\.mp4$/i.test(name); }
export function listedStill(name:string) { return /^[A-Za-z0-9_-]{1,248}\.(?:jpe?g|dng|insp|heic|png)$/i.test(name); }
export function jpeg(name:string) { return listedStill(name) && /\.jpe?g$/i.test(name); }
// Unlike a preview URL, a transfer leaf must also be a regular Windows filename.
const device=/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])\./i;
export function original(name:string) { return name.length<=255 && (eligible(name)||jpeg(name)&&!device.test(name)); }
// Luna AI Cut deviceMedia.videoKey: prefix and extension ignore case, key does not.
export function lrvKey(name:string) { return /^(?:VID|LRV|LIV)_([A-Za-z0-9_-]{1,247})\.lrv$/i.exec(name)?.[1]; }
export function parseIndex(html:string,accept=eligible):string[] {
 const seen=new Set<string>(), names:string[]=[];
 let recognized=false;
 for(const match of html.matchAll(INDEX_RE)) {
   recognized=true;
   const {href,name}=match.groups!;
   if(href!==name || !accept(name)) continue;
   const key=name.toLowerCase();
   if(seen.has(key)) throw Error('ambiguous');
   seen.add(key); names.push(name);
 }
 if(!recognized) throw Error('unsupported-index');
 return names.sort();
}
