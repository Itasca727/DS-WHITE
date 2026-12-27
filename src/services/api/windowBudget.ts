// WHITE Pro V13: independent window-risk accounting. Never rewrites request bodies.
import type { CreateMessageRequest, MessageUsage } from './types.js'
import { measureRequest, median, type Budget, type BudgetRecord } from './requestBudget.js'
import type { FileAttachment, Message } from '../chat/types.js'

export const WINDOW_LIMIT = 1_000_000
export const WINDOW_RESERVE = 96_000 // client planning margin, not model max output
export type WindowEvidence = {group:string; legacyGroup:string; visible:number; opaque:Record<string,number>; unknown:number; images:number; documents:number; webpages:number}
export type WindowRecord = BudgetRecord & {windowEvidence?:WindowEvidence;firstInputTokens?:number}
const safeNumber = (n:unknown):n is number => typeof n==='number' && Number.isFinite(n) && n>=0
export const firstInputCount = (u?:MessageUsage):number|undefined => {
  if(!u || ![u.input_tokens,u.cache_creation_input_tokens,u.cache_read_input_tokens].every(safeNumber)){return undefined}
  const n=u.input_tokens+u.cache_creation_input_tokens+u.cache_read_input_tokens
  return Number.isSafeInteger(n) && n>0?n:undefined
}
// Only opaque fingerprints and numeric estimates are retained, not file IDs, URLs or signatures.
// Local comparison hint, never an authorization or cryptographic proof.
const fingerprint=(s:string)=>{let a=2166136261,b=0x9e3779b9;for(let i=0;i<s.length;i++){const x=s.charCodeAt(i);a=Math.imul(a^x,16777619);b=Math.imul(b^x,2246822519)}return `${s.length}:${a>>>0}:${b>>>0}`}
export const windowConfig=(p:{injection?:string;retrieval?:string;cachePolicy?:string;privateMode?:boolean;reuseArchive?:boolean;background?:boolean},enabled:boolean,recall:boolean,libraries:string[]=[])=>JSON.stringify([p.injection,p.retrieval,p.cachePolicy,!!p.privateMode,p.reuseArchive!==false,enabled,recall,!!p.background,libraries.map(fingerprint).sort()])
export const requestFiles=(history:Message[],question:{files:FileAttachment[]})=>[...history.flatMap(m=>m.role==='user'?m.files:[]),...question.files]
// File size is NOT parsed text length. PDF/Office extraction and compressed pages can vary greatly.
export const documentAllowance=(file?:Pick<FileAttachment,'size'|'mimeType'|'name'>)=>{
  if(!file||!safeNumber(file.size)||file.size===0){return 32_768}
  const text=/^text\//i.test(file.mimeType)||/\.(txt|md|csv|json|xml|html|log|ts|py|js)$/i.test(file.name)
  return Math.max(8192,Math.ceil(file.size/(text?1:4)))
}
export const windowEvidence=(body:CreateMessageRequest,budget:Budget=measureRequest(body),files:FileAttachment[]=[],config=''):WindowEvidence=>{
  const byId=new Map(files.filter(f=>f.serverId).map(f=>[f.serverId!,f]))
  const opaque:Record<string,number>={},occurrences=new Map<string,number>()
  let unknown=0,images=0,documents=0,webpages=0,han=0,latin=0,other=0,examined=0
  const sample=(text:string)=>{for(const c of text.slice(0,Math.min(4000,Math.max(0,32000-examined)))){examined++;if(/\p{Script=Han}/u.test(c)){han++;}else if(/[a-z]/i.test(c)){latin++;}else {other++}}}
  const add=(kind:string,id:string,cost:number)=>{const base=kind+':'+fingerprint(id),n=(occurrences.get(base)??0)+1;occurrences.set(base,n);opaque[base+':'+n]=cost}
  sample(body.system)
  for(const m of body.messages){if(typeof m.content==='string'){sample(m.content);continue}
    for(const b of m.content){
      if(b.type==='text'){sample(b.text);continue}
      if(b.type==='thinking'){sample(b.thinking);continue}
      if(b.type==='image'){images++;add('image',b.source.file_id,1024);continue} // official current Flash per-image maximum
      if(b.type==='document'){documents++;unknown++;add('doc',b.source.file_id,documentAllowance(byId.get(b.source.file_id)));continue}
      if(b.type==='web_fetch_tool_result'&&b.kind==='read_link'&&b.content.type==='web_fetch_result'){
        webpages++;unknown++
        // Encrypted length is only a risk proxy. Do not decode or treat ciphertext as model text.
        add('page',b.signature||b.tool_use_id,Math.max(8192,Math.ceil((b.signature?.length??0)*0.75/2)));continue
      }
      if(b.type!=='server_tool_use'){unknown++;add('opaque',JSON.stringify(b),8192)}
    }
  }
  const textClass=han>latin*1.5?'han':latin>han*1.5?'latin':other>han+latin?'symbols':'mixed'
  return {group:JSON.stringify([budget.group,config,textClass]),legacyGroup:budget.group,visible:Math.max(0,budget.raw-budget.fileEstimate),opaque,unknown,images,documents,webpages}
}
const sum=(v:number[])=>v.reduce((a,b)=>a+b,0)
const good=(r:WindowRecord)=>r.kind==='chat'&&r.status==='complete'&&!!r.budget&&!r.budget.title
const usageForWindow=(r:WindowRecord)=>safeNumber(r.firstInputTokens)&&r.firstInputTokens>0?r.firstInputTokens:r.runtimeTools===false&&safeNumber(r.usage?.prompt_tokens)&&r.usage!.prompt_tokens>0?r.usage!.prompt_tokens:undefined
const validEvidence=(v:WindowEvidence|undefined):v is WindowEvidence=>!!v&&typeof v.group==='string'&&safeNumber(v.visible)&&!!v.opaque&&typeof v.opaque==='object'&&Object.values(v.opaque).every(safeNumber)
export function assessWindow(e:WindowEvidence,records:WindowRecord[],scope:string){
  const same=records.filter(r=>good(r)&&r.scope===scope&&validEvidence(r.windowEvidence)&&r.windowEvidence.group===e.group)
  const samples=same.filter(r=>!Object.keys(r.windowEvidence!.opaque).length&&r.windowEvidence!.visible>=256).map(r=>{const u=usageForWindow(r);return u===undefined?0:u/r.windowEvidence!.visible}).filter(v=>v>=0.25&&v<=4).slice(0,20)
  const calibrated=samples.length>=3, factor=calibrated?median(samples):1
  const highFactor=calibrated?Math.max(1.10,factor*1.08,...samples.slice(0,10)):1.25
  const keys=Object.keys(e.opaque),staticOpaque=sum(Object.values(e.opaque));let opaqueCenter=staticOpaque,opaqueHigh=Math.ceil(staticOpaque*1.15),matched=0
  // For matching opaque inputs use actual first-inference evidence, not cumulative tool billing.
  // Require all prior opaque occurrences to still exist. Newly added inputs retain their own heuristic.
  const candidates=same.filter(r=>{const p=r.windowEvidence!;const k=Object.keys(p.opaque);return k.length>0&&k.every(key=>Object.hasOwn(e.opaque,key))&&usageForWindow(r)!==undefined}).slice(0,12)
  if(candidates.length){
    matched=Math.max(...candidates.map(r=>Object.keys(r.windowEvidence!.opaque).length))
    const estimates=candidates.filter(r=>Object.keys(r.windowEvidence!.opaque).length===matched).map(r=>{
      const p=r.windowEvidence!,actual=usageForWindow(r)!,novel=sum(keys.filter(k=>!Object.hasOwn(p.opaque,k)).map(k=>e.opaque[k]!))
      // Residual is a conservative estimate, not a measured per-document breakdown.
      return {center:Math.max(0,actual-p.visible*factor)+novel,high:Math.max(0,actual-p.visible*Math.min(factor,1))*1.20+novel*1.15}
    })
    opaqueCenter=Math.ceil(median(estimates.map(x=>x.center)))
    opaqueHigh=Math.ceil(Math.max(...estimates.map(x=>x.high),opaqueCenter))
  }
  // V11 lacked opaque fingerprints. Use a compatible non-tool completed usage as a
  // conservative risk hint only, never as a calibration sample or exact matching evidence.
  let legacy=false
  if(keys.length&&!matched){
    const prior=records.find(r=>good(r)&&r.scope===scope&&!r.windowEvidence&&r.runtimeTools===false&&r.budget!.group===e.legacyGroup&&r.budget!.attachments===e.images+e.documents&&r.budget!.opaque===e.webpages&&usageForWindow(r)!==undefined)
    if(prior){const residual=Math.max(0,usageForWindow(prior)!-(prior.budget!.raw-prior.budget!.fileEstimate));opaqueHigh=Math.max(opaqueHigh,Math.ceil(residual*1.2));legacy=true}
  }
  opaqueCenter=Math.max(opaqueCenter,e.images*1024)
  opaqueHigh=Math.max(opaqueHigh,e.images*1024)
  const estimated=Math.ceil(e.visible*factor+opaqueCenter)
  const high=Math.max(estimated,Math.ceil(e.visible*highFactor+opaqueHigh))
  return {estimated,high,factor,samples:samples.length,calibrated,opaqueEstimate:opaqueCenter,opaqueHigh,matched,legacy,unknown:e.unknown,images:e.images,documents:e.documents,webpages:e.webpages,remaining:Math.max(0,WINDOW_LIMIT-WINDOW_RESERVE-high),blocked:high+WINDOW_RESERVE>WINDOW_LIMIT}
}
