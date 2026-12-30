import { protectedGet,protectedSet,flushVault,vaultEnabled } from './privacyVault.js'
import { create } from 'zustand'
export type Favorite = { sessionId:string; messageId:string; title:string; text:string; savedAt:number }
export type FavoriteFolder = { id:string; sessionId:string; name:string; title:string }
type Placement = { sessionId:string; messageId:string; groupId:string }
type GroupState = { folders:FavoriteFolder[]; placements:Placement[] }
type FavoriteState = GroupState & { items:Favorite[] }
// Keep the original favorite storage key and array format unchanged for upgrades and rollback.
const readFavorite=(key:string)=>vaultEnabled()?protectedGet(key):localStorage.getItem(key)
const KEY = 'white:reply-favorites:v3'
const GROUP_KEY = 'white:reply-favorite-groups:v3'
const valid = (x:any):x is Favorite => !!x && typeof x.sessionId==='string' && typeof x.messageId==='string' && typeof x.title==='string' && typeof x.text==='string' && Number.isFinite(x.savedAt)
const validFolder = (x:any):x is FavoriteFolder => !!x && typeof x.id==='string' && !!x.id && typeof x.sessionId==='string' && typeof x.name==='string' && !!x.name.trim() && typeof x.title==='string'
const validPlacement = (x:any):x is Placement => !!x && typeof x.sessionId==='string' && typeof x.messageId==='string' && typeof x.groupId==='string'
const keyOf = (x:{sessionId:string;messageId:string})=>JSON.stringify([x.sessionId,x.messageId])
const loadItems = (strict=false):Favorite[]=>{try{
  const rows=JSON.parse(readFavorite(KEY)??'[]')
  if(strict&&(!Array.isArray(rows)||!rows.every(valid)))throw new Error('本地收藏格式异常，已停止写入以保护原有收藏')
  return Array.isArray(rows)?rows.filter(valid):[]
}catch(error){if(strict)throw error;return []}}
const loadGroups = (items:Favorite[],strict=false):GroupState=>{try{
  const stored=readFavorite(GROUP_KEY)
  const raw=JSON.parse(stored??'null')
  if(strict&&stored!==null&&(!Array.isArray(raw?.folders)||!raw.folders.every(validFolder)||!Array.isArray(raw?.placements)||!raw.placements.every(validPlacement)))throw new Error('本地收藏分组格式异常，已停止写入以保护原有收藏')
  const folders:FavoriteFolder[]=Array.isArray(raw?.folders)?raw.folders.filter(validFolder):[]
  const ids=new Set(items.map(keyOf))
  const placements:Placement[]=Array.isArray(raw?.placements)?raw.placements.filter(validPlacement).filter((p:Placement)=>ids.has(keyOf(p))&&folders.some(f=>f.id===p.groupId&&f.sessionId===p.sessionId)):[]
  return {folders,placements}
}catch(error){if(strict)throw error;return {folders:[],placements:[]}}}
const loadState=(strict=false):FavoriteState=>{const items=loadItems(strict);return {items,...loadGroups(items,strict)}}
export const useFavorites=create<FavoriteState>(()=>loadState())
// Serialize the entire read-modify-write across same-origin tabs and frames.
const LOCK = KEY + ':transaction'
const locked = async <T>(fn:()=>T,write=true):Promise<T>=>{
  if(!globalThis.navigator?.locks)throw new Error('当前浏览器不支持安全的收藏写入，请使用支持 Web Locks 的 HTTPS 浏览器')
  return navigator.locks.request(LOCK,{mode:'exclusive'},async()=>{
    // Let Chromium deliver localStorage updates to other renderers before handoff.
    try{const result=fn();if(write)await flushVault();return result}finally{if(write)await new Promise<void>(resolve=>setTimeout(resolve,10))}
  })
}
const latestState=()=>loadState(true)
const refresh=()=>{void locked(()=>useFavorites.setState(latestState()),false).catch(()=>{ /* preserve last readable state */ })}
if(typeof window!=='undefined'){
  window.addEventListener('storage',event=>{
    if(event.storageArea!==localStorage||(event.key!==null&&event.key!==KEY&&event.key!==GROUP_KEY))return
    if(globalThis.navigator?.locks)refresh()
    else try{useFavorites.setState(latestState())}catch{ /* read-only fallback */ }
  })
  refresh()
}
const groupPart=(s:FavoriteState):GroupState=>({folders:s.folders,placements:s.placements})
const commit=(next:FavoriteState,writeItems:boolean,writeGroups:boolean)=>{
  // Write group metadata first; if updating the legacy array fails, restore previous metadata.
  // Serialize both values before touching storage. Rollback is inside the same lock.
  const old=writeGroups?readFavorite(GROUP_KEY):null
  const groups=writeGroups?JSON.stringify(groupPart(next)):null
  const items=writeItems?JSON.stringify(next.items):null
  if(groups!==null)protectedSet(GROUP_KEY,groups)
  try{if(items!==null)protectedSet(KEY,items)}
  catch(error){
    if(groups!==null){try{if(old===null)protectedSet(GROUP_KEY,null);else protectedSet(GROUP_KEY,old)}catch{
      // Do not claim rollback succeeded when storage itself is unavailable.
      throw new Error('收藏写入失败，分组回滚也失败；请保留备份并检查本机存储')
    }}
    throw error
  }
  useFavorites.setState(next)
}
const removeFrom=(s:FavoriteState,sessionId:string,messageId:string)=>{
  const key=keyOf({sessionId,messageId})
  const placements=s.placements.filter(p=>keyOf(p)!==key)
  commit({...s,items:s.items.filter(x=>keyOf(x)!==key),placements},true,placements.length!==s.placements.length)
}
export const removeFavorite=(sessionId:string,messageId:string)=>locked(()=>removeFrom(latestState(),sessionId,messageId))
export const toggleFavorite=(sessionId:string,messageId:string,title:string,text:string)=>locked(()=>{
  const s=latestState(),key=keyOf({sessionId,messageId})
  if(s.items.some(x=>keyOf(x)===key)){removeFrom(s,sessionId,messageId);return false}
  if(!text.trim())return false
  const placements=s.placements.filter(p=>keyOf(p)!==key)
  commit({...s,items:[{sessionId,messageId,title,text,savedAt:Date.now()},...s.items],placements},true,placements.length!==s.placements.length);return true
})
const checkName=(name:string)=>{const n=name.trim();if(!n||n.length>80||n==='未分组')throw new Error('请输入 1–80 字的分组名称，不能使用“未分组”');return n}
const newId=()=>crypto.randomUUID()
export const createFavoriteFolder=(sessionId:string,title:string,name:string)=>locked(()=>{
  const s=latestState(),n=checkName(name)
  if(s.folders.some(f=>f.sessionId===sessionId&&f.name===n))throw new Error('该分组已存在')
  const folder={id:newId(),sessionId,name:n,title}
  commit({...s,folders:[...s.folders,folder]},false,true);return folder.id
})
export const renameFavoriteFolder=(id:string,name:string)=>locked(()=>{
  const s=latestState(),folder=s.folders.find(f=>f.id===id),n=checkName(name)
  if(!folder)throw new Error('分组已不存在')
  if(s.folders.some(f=>f.id!==id&&f.sessionId===folder.sessionId&&f.name===n))throw new Error('该分组已存在')
  commit({...s,folders:s.folders.map(f=>f.id===id?{...f,name:n}:f)},false,true)
})
export const deleteFavoriteFolder=(id:string)=>locked(()=>{
  const s=latestState()
  commit({...s,folders:s.folders.filter(f=>f.id!==id),placements:s.placements.filter(p=>p.groupId!==id)},false,true)
})
export const moveFavorites=(sessionId:string,messageIds:string[],groupId:string|null)=>locked(()=>{
  const s=latestState()
  if(groupId!==null&&!s.folders.some(f=>f.id===groupId&&f.sessionId===sessionId))throw new Error('目标分组不存在')
  const ids=new Set(s.items.filter(x=>x.sessionId===sessionId&&messageIds.includes(x.messageId)).map(x=>x.messageId))
  const placements=s.placements.filter(p=>p.sessionId!==sessionId||!ids.has(p.messageId))
  if(groupId!==null)for(const messageId of ids)placements.push({sessionId,messageId,groupId})
  commit({...s,placements},false,true)
})
export const exportFavorites=()=>locked(()=>{const s=latestState();return JSON.stringify({version:2,items:s.items,...groupPart(s)},null,2)},false)
export const importFavorites=(raw:string)=>locked(()=>{
  const data=JSON.parse(raw)
  if(![1,2].includes(data?.version)||!Array.isArray(data.items)||!data.items.every(valid))throw new Error('收藏文件格式无效')
  if(data.version===2&&(!Array.isArray(data.folders)||!data.folders.every(validFolder)||!Array.isArray(data.placements)||!data.placements.every(validPlacement)))throw new Error('收藏分组文件格式无效')
  const s=latestState(),items:Favorite[]=[],folders=[...s.folders],placements=[...s.placements]
  const seen=new Set<string>()
  // Existing entries win, including their original text and timestamp.
  for(const x of s.items){const k=keyOf(x);if(!seen.has(k)){seen.add(k);items.push(x)}}
  let added=0, skipped=0
  for(const x of data.items as Favorite[]){const k=keyOf(x);if(seen.has(k)){skipped++;continue}seen.add(k);items.push({sessionId:x.sessionId,messageId:x.messageId,title:x.title,text:x.text,savedAt:x.savedAt});added++}
  if(data.version===2){
    const mapped=new Map<string,string>(), imported=new Set<string>()
    for(const f of data.folders as FavoriteFolder[]){
      const k=JSON.stringify([f.sessionId,f.id]);if(imported.has(k))throw new Error('收藏文件包含重复分组编号');imported.add(k)
      const name=checkName(f.name)
      let dest=folders.find(x=>x.sessionId===f.sessionId&&x.name===name)
      if(!dest){dest={id:newId(),sessionId:f.sessionId,name,title:f.title};folders.push(dest)}
      mapped.set(k,dest.id)
    }
    const placed=new Set(placements.map(keyOf))
    for(const p of data.placements as Placement[]){const k=keyOf(p),id=mapped.get(JSON.stringify([p.sessionId,p.groupId]));if(id&&seen.has(k)&&!placed.has(k)){placements.push({...p,groupId:id});placed.add(k)}}
  }
  commit({items:items.sort((a,b)=>b.savedAt-a.savedAt),folders,placements},true,data.version===2)
  return {added,skipped,total:items.length}
})
