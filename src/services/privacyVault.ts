/** Optional device-local vault. No external service, no password recovery. */
const VAULT='white:privacy-vault:v9'
const KEYS=['white:memory-library:v1','white:memory-tasks:v2','white:reply-favorites:v3','white:reply-favorite-groups:v3','white:pro:index:1','white:pro:undo:1','chat-demo:api-key'] as const
const LOG='white:security-log:v9'
const ITERATIONS=600000
const encode=(s:string)=>new TextEncoder().encode(s)
const decode=(b:ArrayBuffer)=>new TextDecoder('utf-8',{fatal:true}).decode(b)
const b64=(b:Uint8Array)=>{let s='';for(let i=0;i<b.length;i+=8192)s+=String.fromCharCode(...b.subarray(i,i+8192));return btoa(s)}
const unb64=(s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0))
const random=(n:number)=>crypto.getRandomValues(new Uint8Array(n))
const requireCrypto=()=>{if(!globalThis.crypto?.subtle)throw Error('此浏览器不支持安全 WebCrypto，请使用 HTTPS 或更新浏览器')}
export const deriveVaultKey=async(password:string,salt:Uint8Array<ArrayBuffer>)=>{
  requireCrypto()
  const material=await crypto.subtle.importKey('raw',encode(password),'PBKDF2',false,['deriveKey'])
  return crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt,iterations:ITERATIONS},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt'])
}
const seal=async(key:CryptoKey,text:string,aad:string)=>{
  const iv=random(12),cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encode(aad)},key,encode(text))
  return {iv:b64(iv),cipher:b64(new Uint8Array(cipher))}
}
const open=async(key:CryptoKey,record:{iv:string;cipher:string},aad:string)=>decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(record.iv),additionalData:encode(aad)},key,unb64(record.cipher)))
type Envelope={version:9;salt:string;iv:string;cipher:string}
type Values=Record<string,string>
let key:CryptoKey|undefined,salt='',values:Values={},queue:Promise<void>=Promise.resolve(),pending=0,failed=false
let releaseLock:(()=>void)|undefined
const listeners=new Set<()=>void>()
const changed=()=>{for(const listener of listeners)try{listener()}catch{/* UI listener must not interrupt saves */}}
export const vaultStatus=()=>({enabled:vaultEnabled(),unlocked:!!key,pending,failed})
export const subscribeVault=(listener:()=>void)=>{listeners.add(listener);return ()=>{listeners.delete(listener)}}
export const vaultEnabled=()=>{try{return localStorage.getItem(VAULT)!==null}catch{return false}}
export const securityLog=(event:string)=>{
  try{const rows=JSON.parse(localStorage.getItem(LOG)??'[]');localStorage.setItem(LOG,JSON.stringify([{at:Date.now(),event},...(Array.isArray(rows)?rows:[])].slice(0,100)))}catch{/* never log contents or block chat */}
}
export const readSecurityLog=():{at:number;event:string}[]=>{try{const rows=JSON.parse(localStorage.getItem(LOG)??'[]');return Array.isArray(rows)?rows:[]}catch{return []}}
const exclusive=async()=>{
  if(releaseLock)return
  if(!navigator.locks)throw Error('此浏览器缺少 Web Locks，无法安全启用多标签页互斥保护')
  await new Promise<void>((resolve,reject)=>{
    void navigator.locks.request('white-privacy-vault-v9',{ifAvailable:true},async lock=>{
      if(!lock){reject(Error('另一个 WHITE 页面已解锁，请先关闭它'));return}
      await new Promise<void>(done=>{releaseLock=done;resolve()})
    }).catch(reject)
  })
}
const release=()=>{releaseLock?.();releaseLock=undefined}
const writeEnvelope=async(k:CryptoKey,s:string,v:Values)=>{
  const sealed=await seal(k,JSON.stringify(v),'WHITE-v9-vault')
  localStorage.setItem(VAULT,JSON.stringify({version:9,salt:s,...sealed} satisfies Envelope))
}
const readEnvelope=():Envelope=>{
  const v=JSON.parse(localStorage.getItem(VAULT)??'null')
  if(v?.version!==9||typeof v.salt!=='string'||typeof v.iv!=='string'||typeof v.cipher!=='string'||unb64(v.salt).length!==16||unb64(v.iv).length!==12)throw Error('加密库格式损坏，请保留文件，不要覆盖')
  return v
}
export const createVault=async(password:string)=>{
  if(password.length<10)throw Error('密码至少10个字符，建议使用独立长密码')
  await exclusive()
  try{
    if(vaultEnabled())throw Error('已存在加密库，不会覆盖')
    const v:Values={};for(const id of KEYS){const raw=localStorage.getItem(id);if(raw!==null)v[id]=raw}
    const s=random(16),k=await deriveVaultKey(password,s)
    await writeEnvelope(k,b64(s),v)
    // Verify that the ciphertext can be read back before removing any original storage.
    const stored=readEnvelope();if(await open(k,stored,'WHITE-v9-vault')!==JSON.stringify(v))throw Error('加密验证失败，原数据保留')
    if(KEYS.some(id=>localStorage.getItem(id)!==(v[id]??null))){localStorage.removeItem(VAULT);throw Error('检测到其他页面修改数据，请关闭其他页面再启用加密')}
    for(const id of KEYS)localStorage.removeItem(id)
    key=k;salt=b64(s);values=v;securityLog('启用本地加密');changed()
  }catch(e){release();throw e}
}
export const unlockVault=async(password:string)=>{
  await exclusive()
  try{
    const v=readEnvelope(),k=await deriveVaultKey(password,unb64(v.salt))
    const parsed=JSON.parse(await open(k,v,'WHITE-v9-vault')) as Values
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||Object.entries(parsed).some(([id,value])=>!(KEYS as readonly string[]).includes(id)||typeof value!=='string'))throw Error('加密内容格式错误')
    // Interrupted migration can leave identical plaintext. Never discard a differing old-tab write.
    for(const id of KEYS){const raw=localStorage.getItem(id);if(raw!==null&&raw!==parsed[id])throw Error('检测到旧页面留下的不同明文数据，请备份后处理；不会覆盖任何一份')}
    for(const id of KEYS)if(localStorage.getItem(id)!==null)localStorage.removeItem(id)
    key=k;salt=v.salt;values=parsed;securityLog('本地加密库已解锁');changed()
  }catch(e){release();throw e}
}
export const protectedGet=(id:string):string|null=>{
  if(!vaultEnabled()){try{return localStorage.getItem(id)}catch{return null}}
  if(!key)throw Error('加密库未解锁')
  return values[id]??null
}
export const protectedSet=(id:string,value:string|null)=>{
  if(!vaultEnabled()){if(value===null)localStorage.removeItem(id);else localStorage.setItem(id,value);return}
  if(!key)throw Error('加密库未解锁')
  if(!(KEYS as readonly string[]).includes(id))throw Error('未知加密存储字段')
  if(value===null)delete values[id];else values[id]=value
  const snapshot={...values},k=key,s=salt
  pending++;changed()
  queue=queue.catch(()=>{}).then(()=>writeEnvelope(k,s,snapshot)).then(()=>{failed=false},()=>{failed=true;securityLog('加密保存失败（未覆盖上一份密文）')}).finally(()=>{pending--;changed()})
}
export const flushVault=async()=>{await queue;if(failed)throw Error('加密保存失败，请勿关闭页面；先导出加密备份或重试保存')}
export const retryVault=async()=>{if(!key)throw Error('加密库未解锁');const snapshot={...values},k=key,s=salt;pending++;changed();queue=queue.catch(()=>{}).then(()=>writeEnvelope(k,s,snapshot)).then(()=>{failed=false},()=>{failed=true}).finally(()=>{pending--;changed()});await flushVault()}
export const lockVault=async()=>{await flushVault();securityLog('锁定本地加密库');location.reload()}
// Separate password-encrypted portable backup. Never embed the API key in backups.
export type SecureBackup={version:1;format:'white-encrypted-backup';kind:'memory'|'favorites'|'chat';salt:string;iv:string;cipher:string}
export const encryptBackup=async(data:string,password:string,kind:SecureBackup['kind']):Promise<string>=>{
  if(password.length<10)throw Error('备份密码至少10字符')
  const s=random(16),k=await deriveVaultKey(password,s)
  return JSON.stringify({version:1,format:'white-encrypted-backup',kind,salt:b64(s),...await seal(k,data,'WHITE-backup:'+kind)} satisfies SecureBackup)
}
export const decryptBackup=async(raw:string,password:string,kind:SecureBackup['kind'])=>{
  const v=JSON.parse(raw) as SecureBackup
  if(v?.version!==1||v.format!=='white-encrypted-backup'||v.kind!==kind||typeof v.salt!=='string'||typeof v.iv!=='string'||typeof v.cipher!=='string'||unb64(v.salt).length!==16||unb64(v.iv).length!==12)throw Error('加密备份类型或格式错误')
  return open(await deriveVaultKey(password,unb64(v.salt)),v,'WHITE-backup:'+kind)
}
export const encodeBackupBlob=async(blob:Blob)=>b64(new Uint8Array(await blob.arrayBuffer()))
export const decodeBackupBlob=(value:string)=>new Blob([unb64(value)],{type:'application/zip'})
