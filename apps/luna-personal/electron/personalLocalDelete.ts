import { app, ipcMain, type WebContents } from 'electron'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { promisify } from 'node:util'
import path from 'node:path'
import { getSettings } from './storage/fileService'

const run = promisify(execFile)
const changed = () => Error('File or PC/NAS folder changed. Refresh the gallery.')
export async function deleteIdentity(file:string, directory=false) {
  const s=await lstat(file,{bigint:true})
  if (!s.ino || (directory ? !s.isDirectory() : !s.isFile() || s.nlink!==1n)) throw changed()
  return (directory?[s.dev,s.ino,s.birthtimeNs]:[s.dev,s.ino,s.birthtimeNs,s.ctimeNs,s.mtimeNs,s.size]).join(':')
}
type Entry={root:string,rootId:string,file:string,id:string}
type Item={entry:Entry,stamp:string}
type Review={items:Item[],singleD01:boolean,mode:'trash'|'permanent',token:string,expires:number}
const listings=new WeakMap<WebContents,Map<string,Entry>>()
const pending=new WeakMap<WebContents,Review>()
export function bindDeleteRows(sender:WebContents,root:string,rootId:string,files:{id:string,deleteIdentity?:string,deleteKey?:string}[]) {
  const entries=new Map<string,Entry>()
  for(const f of files) {
    if(!rootId || !f.deleteIdentity || path.dirname(f.id)!==path.resolve(root) || !/\.(mp4|jpe?g)$/i.test(f.id) || /^(LRV_|\.)/i.test(path.basename(f.id)))continue
    f.deleteKey=randomUUID();entries.set(f.deleteKey,{root,rootId,file:f.id,id:f.deleteIdentity});delete f.deleteIdentity
  }
  listings.set(sender,entries);pending.delete(sender)
}
async function verify(e:Entry) {
  if ((await getSettings()).personalGalleryFolder!==e.root || await deleteIdentity(e.root,true)!==e.rootId || await deleteIdentity(e.file)!==e.id)throw changed()
}
async function operation(mode:string,file:string,stamp:string) {
  const sim=!app.isPackaged && process.env.LUNA_PERSONAL_CHECK==='1'
  const exe=sim?path.join(app.getAppPath(),'e2e','personal-local-delete-sim.exe'):
    path.join(app.isPackaged?process.resourcesPath:path.join(app.getAppPath(),'resources'),'personal-local-delete.exe')
  try{return (await run(exe,[mode,file,stamp],{windowsHide:true,timeout:30000})).stdout.trim()}
  catch {throw Error('Operation not confirmed. Check the file and refresh the gallery.')}
}
function issue(sender:WebContents,items:Item[],singleD01:boolean,mode:Review['mode']) {
  const token=randomUUID();pending.set(sender,{items,singleD01,mode,token,expires:Date.now()+60000});return {token,paths:items.map(i=>i.entry.file),mode}
}
export function registerLocalDelete() {
  ipcMain.handle('personal:localDeleteReview',async({sender},key)=>{
    pending.delete(sender);const listing=listings.get(sender),singleD01=typeof key==='string',keys=singleD01?[key]:key
    if(!listing||!Array.isArray(keys)||!keys.length||keys.length>listing.size||new Set(keys).size!==keys.length)throw changed()
    const items:Item[]=[]
    for(const k of keys){const entry=listing.get(k);if(!entry)throw changed();await verify(entry)
      const stamp=await operation('review',entry.file,'-');await verify(entry)
      if(!/^[a-f0-9-]+$/.test(stamp)||listing!==listings.get(sender))throw changed();items.push({entry,stamp})}
    return issue(sender,items,singleD01,'trash')
  })
  ipcMain.handle('personal:localDeleteDecision',async({sender},token,yes)=>{
    const r=pending.get(sender);if(!r||r.token!==token)throw changed();pending.delete(sender)
    if(yes!==true)return null
    const listing=listings.get(sender),current=()=>{if(!listing||listing!==listings.get(sender)||Date.now()>r.expires)throw changed()}
    for(const {entry,stamp} of r.items){current();await verify(entry);if(await operation('review',entry.file,'-')!==stamp)throw changed()}
    for(const {entry,stamp} of r.items){await verify(entry);current();const result=await operation(r.mode,entry.file,stamp)
      if(result==='too-large'&&r.singleD01&&r.mode==='trash'){await verify(entry);current();return issue(sender,r.items,true,'permanent')}
      if(result==='too-large')throw Error('Too large for the Recycle Bin. Remaining files were not moved.')
      if(result!=='')throw changed()}
    return null
  })
}
