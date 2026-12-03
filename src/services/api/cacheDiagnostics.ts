import { assessWindow,type WindowEvidence } from './windowBudget.js'
import { create } from 'zustand'
import type { CreateMessageRequest, MessageUsage } from './types.js'
import { measureRequest,measureMessage,estimateTextTokens,calibrate,predictCache,type Budget,type BudgetParts,type Prediction } from './requestBudget.js'

export type RequestKind = 'chat' | 'memory-summary' | 'auxiliary'
export type RequestTag = { kind: RequestKind; scope?: string; label?: string; replyId?:string; budgetParts?:BudgetParts; windowEvidence?:WindowEvidence }
export type CacheUsage = { prompt_tokens: number; prompt_cache_hit_tokens: number; prompt_cache_miss_tokens: number }
export type PrefixDiff = { previousCount: number; currentCount: number; commonMessages: number; systemChanged: boolean; optionsChanged: string[]; firstChange: string; previousRole?: string; currentRole?: string; previousBytes?:number; commonBytes?:number; requestGapMs?:number; firstChar?:number; currentBytes?:number; exactField?:string; previousFieldChars?:number; currentFieldChars?:number }
export type CacheRecord = { id: string; at: number; kind: RequestKind; scope?: string; label?: string; model: string; status: 'complete' | 'incomplete' | 'failed'; usage?: CacheUsage; diff?: PrefixDiff; compared: boolean; replyId?:string; budget?:Budget; estimatedInput?:number; runtimeTools?:boolean; outputTokens?:number; cachePrediction?:Prediction;windowEvidence?:WindowEvidence;firstInputTokens?:number }
type State = { enabled: boolean; records: CacheRecord[]; autoCheck:boolean; threshold:number; minTokens:number; rawCompare:boolean }
const KEY = 'white:cache-diagnostics:v1'
const defaults:State={enabled:true,records:[],autoCheck:true,threshold:60,minTokens:8192,rawCompare:false}
const read = (): State => {
  try { const v = JSON.parse(localStorage.getItem(KEY) ?? 'null'); if (v && typeof v.enabled === 'boolean' && Array.isArray(v.records)) return {...defaults, enabled:v.enabled,records:v.records.slice(0,120),autoCheck:v.autoCheck!==false,threshold:[30,50,60,70,80,90].includes(v.threshold)?v.threshold:60,minTokens:[4096,8192,32768].includes(v.minTokens)?v.minTokens:8192} } catch { /* diagnostics never block chat */ }
  return {...defaults}
}
export const useCacheDiagnostics = create<State>(() => read())
const save = (state: State) => { useCacheDiagnostics.setState(state); try { localStorage.setItem(KEY, JSON.stringify({...state,rawCompare:false})) } catch { /* in-memory results still available */ } }
type Signature = { system: string; messages: { hash: string; role: string; bytes:number; tokens:number }[]; options: Record<string,string>; systemBytes:number; systemTokens:number; at:number }
// Hashes are in RAM; only comparison metadata and usage are persisted. Raw comparison is opt-in, RAM only.
const prior = new Map<string, Signature>()
type Raw={system:string;messages:string[];options:Record<string,string>;bytes:number}
const rawPrior = new Map<string,Raw>()
let rawPair:{scope?:string;previous:Raw;current:Raw}|undefined
let epoch = 0
let sequence = 0
const clearRaw=()=>{rawPrior.clear();rawPair=undefined}
// Also discard sensitive request bodies when the page is hidden.
if(typeof document!=='undefined')document.addEventListener('visibilitychange',()=>{if(document.hidden&&useCacheDiagnostics.getState().rawCompare)setRawCompare(false)})
export const setCacheDiagnostics = (enabled: boolean) => { epoch++; prior.clear(); clearRaw(); save({ ...useCacheDiagnostics.getState(), enabled,rawCompare:false }) }
export const clearCacheDiagnostics = () => { epoch++; prior.clear(); clearRaw(); save({ ...useCacheDiagnostics.getState(), records: [],rawCompare:false }) }
export const setCacheAutoCheck=(autoCheck:boolean)=>save({...useCacheDiagnostics.getState(),autoCheck})
export const setCacheThreshold=(threshold:number)=>{if([30,50,60,70,80,90].includes(threshold))save({...useCacheDiagnostics.getState(),threshold})}
export const setCacheMinTokens=(minTokens:number)=>{if([4096,8192,32768].includes(minTokens))save({...useCacheDiagnostics.getState(),minTokens})}
export const setRawCompare=(rawCompare:boolean)=>{epoch++;prior.clear();clearRaw();save({...useCacheDiagnostics.getState(),rawCompare})}
const stringify=(value:unknown)=>JSON.stringify(value)??'undefined'
const byteLength=(text:string)=>new TextEncoder().encode(text).length
const digest = async (text: string) => {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2,'0')).join('')
}
export const requestSignature = async (body: CreateMessageRequest): Promise<Signature> => {
  const { system, messages, ...options } = body
  const [systemHash, messageHashes] = await Promise.all([digest(stringify(system)), Promise.all(messages.map(async m => {const text=stringify(m);return {role:m.role,hash:await digest(text),bytes:byteLength(text),tokens:measureMessage(m).raw}}))])
  const optionHashes = await Promise.all(Object.entries(options).map(async ([k,v]) => [k, await digest(stringify(v))] as const))
  return { system: systemHash, messages: messageHashes, options: Object.fromEntries(optionHashes), systemBytes:byteLength(stringify(system)), systemTokens:estimateTextTokens(system), at:Date.now() }
}
export const compareSignatures = (a: Signature, b: Signature): PrefixDiff => {
  let common = 0
  while (common < Math.min(a.messages.length, b.messages.length) && a.messages[common]!.hash === b.messages[common]!.hash) common++
  const systemChanged = a.system !== b.system
  const optionsChanged = [...new Set([...Object.keys(a.options), ...Object.keys(b.options)])].filter(k => a.options[k] !== b.options[k])
  const firstChange = systemChanged ? 'system（开头系统提示词）' : common === a.messages.length && common === b.messages.length ? '消息完全相同' : common === a.messages.length ? `第 ${common+1} 条（末尾追加，原消息全部一致）` : common === b.messages.length ? `第 ${common+1} 条（当前请求不再包含此消息）` : `第 ${common+1} 条消息`
  const previousBytes=a.systemBytes+a.messages.reduce((n,m)=>n+m.bytes,0),commonBytes=systemChanged?0:a.systemBytes+a.messages.slice(0,common).reduce((n,m)=>n+m.bytes,0)
  return { previousBytes, commonBytes, currentBytes:b.systemBytes+b.messages.reduce((n,m)=>n+m.bytes,0),requestGapMs:Math.max(0,b.at-a.at), previousCount: a.messages.length, currentCount: b.messages.length, commonMessages: common, systemChanged, optionsChanged, firstChange, previousRole: a.messages[common]?.role, currentRole: b.messages[common]?.role }
}
// V11: estimate whole-message reuse separately from the actual cache hit rate.
const forecast=(a:Signature,b:Signature,diff:PrefixDiff,budget:Budget,scope?:string)=>{
  if(diff.optionsChanged.length)return undefined
  const common=diff.systemChanged?0:b.systemTokens+b.messages.slice(0,diff.commonMessages).reduce((n,m)=>n+m.tokens,0)
  // The previous signature carries no raw text. Unchanged prefix is an estimate,
  // not the server's cache unit/token count or a guarantee of persistence.
  return predictCache(common,budget.raw,Math.max(0,b.at-a.at),budget,useCacheDiagnostics.getState().records,scope)
}
export const previewCachePrediction=async(body:CreateMessageRequest,scope:string,budget:Budget)=>{
  if(!useCacheDiagnostics.getState().enabled)return undefined
  const key=JSON.stringify(['chat',scope]),old=prior.get(key)
  if(!old)return undefined
  const current=await requestSignature(body)
  if(prior.get(key)!==old)return undefined
  return forecast(old,current,compareSignatures(old,current),budget,scope)
}
const makeRaw=(body:CreateMessageRequest):Raw|undefined=>{
  const {system,messages,...rest}=body
  const raw={system:stringify(system),messages:messages.map(stringify),options:Object.fromEntries(Object.entries(rest).map(([k,v])=>[k,stringify(v)])),bytes:0}
  raw.bytes=byteLength(raw.system)+raw.messages.reduce((n,m)=>n+byteLength(m),0)+byteLength(stringify(raw.options))
  return raw.bytes<=8*1024*1024?raw:undefined
}
export const firstDifferentChar=(a:string,b:string)=>{let i=0;while(i<Math.min(a.length,b.length)&&a.charCodeAt(i)===b.charCodeAt(i))i++;return i===a.length&&i===b.length?undefined:i}
const addExact=(diff:PrefixDiff,a:Raw,b:Raw)=>{
  const i=diff.commonMessages
  const field=diff.systemChanged?'system':i<Math.min(a.messages.length,b.messages.length)?`messages[${i}]`:diff.optionsChanged.length?diff.optionsChanged[0]:undefined
  if(!field)return
  const old=field==='system'?a.system:field.startsWith('messages[')?a.messages[i]!:a.options[field]??''
  const next=field==='system'?b.system:field.startsWith('messages[')?b.messages[i]!:b.options[field]??''
  diff.firstChar=firstDifferentChar(old,next);diff.exactField=field;diff.previousFieldChars=old.length;diff.currentFieldChars=next.length
}
// Explicit user action only; never included in ordinary diagnostic JSON.
export const getRawCachePair=(scope:string)=>rawPair?.scope===scope&&useCacheDiagnostics.getState().rawCompare?rawPair:undefined
export const normalizeCacheUsage = (usage?: MessageUsage): CacheUsage | undefined => {
  if (!usage) return undefined
  const hit = usage.cache_read_input_tokens, miss = usage.input_tokens + (usage.cache_creation_input_tokens ?? 0)
  if (!Number.isFinite(hit) || !Number.isFinite(miss) || hit < 0 || miss < 0) return undefined
  return { prompt_tokens: hit+miss, prompt_cache_hit_tokens: hit, prompt_cache_miss_tokens: miss }
}
export const cacheTotals = (records: CacheRecord[], kind: RequestKind) => {
  const rows = records.filter(r => r.kind === kind && r.status==='complete' && r.usage)
  const total = rows.reduce((n,r)=>n+r.usage!.prompt_tokens,0), hit = rows.reduce((n,r)=>n+r.usage!.prompt_cache_hit_tokens,0)
  return { count: rows.length, total, hit, miss: total-hit, rate: total ? hit/total*100 : null }
}
export type CacheFinding='no-baseline'|'small'|'healthy'|'changed-options'|'changed-prefix'|'new-input'|'stable-unknown'|'stable-long-gap'
export const cacheFinding=(row:CacheRecord,threshold=60,minTokens=8192):CacheFinding=>{
  if(row.status!=='complete'||!row.usage||!row.diff)return 'no-baseline'
  const u=row.usage,d=row.diff
  if(u.prompt_tokens<minTokens)return 'small'
  if(u.prompt_cache_hit_tokens/u.prompt_tokens*100>=threshold)return 'healthy'
  if(d.optionsChanged.length)return 'changed-options'
  if(d.systemChanged||d.commonMessages<d.previousCount)return 'changed-prefix'
  if(row.cachePrediction&&row.cachePrediction.prefixShare<70)return 'new-input'
  if(!row.cachePrediction&&d.currentBytes&&d.previousBytes&&d.previousBytes/d.currentBytes<0.7)return 'new-input'
  if((d.requestGapMs??0)>=2*60*60*1000)return 'stable-long-gap'
  return 'stable-unknown'
}
export const cacheAlert=(records:CacheRecord[],scope:string,threshold=60,minTokens=8192)=>{
  // Do not mix other sessions, failed replies, cold first requests or auxiliary calls.
  const rows=records.filter(r=>r.kind==='chat'&&r.scope===scope&&r.status==='complete').slice(0,3)
  if(rows.length<3||rows.some(r=>!r.usage||!r.diff||r.usage.prompt_tokens<minTokens||r.usage.prompt_cache_hit_tokens/r.usage.prompt_tokens*100>=threshold))return undefined
  if(new Set(rows.map(r=>r.model)).size!==1)return undefined
  return {count:3,findings:rows.map(r=>cacheFinding(r,threshold,minTokens)),rate:cacheTotals(rows,'chat').rate}
}
export const beginCacheRequest = async (body: CreateMessageRequest, tag: RequestTag) => {
  const at = Date.now(), id = `${at}-${++sequence}`, generation = epoch
  let diff: PrefixDiff | undefined
  let cachePrediction:Prediction|undefined
  const budget=measureRequest(body,tag.budgetParts)
  const estimatedInput=tag.windowEvidence&&tag.scope?assessWindow(tag.windowEvidence,useCacheDiagnostics.getState().records,tag.scope).estimated:calibrate(budget,useCacheDiagnostics.getState().records).estimated
  const {enabled,rawCompare}=useCacheDiagnostics.getState()
  if (enabled) {
    try {
      const key = JSON.stringify([tag.kind, tag.scope ?? tag.label ?? 'default'])
      const current = await requestSignature(body);current.at=at
      if (generation === epoch) {
        const previous = prior.get(key)
        if (previous) {diff = compareSignatures(previous,current);cachePrediction=forecast(previous,current,diff,budget,tag.scope)}
        if(rawCompare&&tag.kind==='chat') {
          const raw=makeRaw(body),old=rawPrior.get(key)
          rawPair=undefined
          if(raw&&old&&diff){addExact(diff,old,raw);rawPair={scope:tag.scope,previous:old,current:raw}}
          rawPrior.clear();if(raw)rawPrior.set(key,raw)
        }
        prior.delete(key); prior.set(key,current)
        while (prior.size > 8) prior.delete(prior.keys().next().value!)
      }
    } catch { /* WebCrypto unavailable: usage logging still works */ }
  }
  return (status: CacheRecord['status'], usage?: MessageUsage, runtimeTools?:boolean,firstInputTokens?:number) => {
    try {
      if (generation !== epoch) return
      const row: CacheRecord = { id, at, kind: tag.kind, scope: tag.scope, label: tag.label, model: body.model, status, usage: normalizeCacheUsage(usage), diff, compared: !!diff,replyId:tag.replyId,budget,estimatedInput,runtimeTools:runtimeTools===undefined?undefined:runtimeTools||!!usage?.server_tool_use?.web_search_requests||!!usage?.server_tool_use?.tool_search,outputTokens:usage?.output_tokens,cachePrediction,windowEvidence:tag.windowEvidence,firstInputTokens }
      const state = useCacheDiagnostics.getState()
      save({ ...state, records: [row, ...state.records].slice(0,120) })
      // Failed/incomplete requests are not a trustworthy warm-cache reference.
      if(status!=='complete'){const key=JSON.stringify([tag.kind,tag.scope??tag.label??'default']);if(prior.get(key)?.at===at){prior.delete(key);rawPrior.delete(key);rawPair=undefined}}
    } catch { /* diagnostics must never break chat */ }
  }
}
