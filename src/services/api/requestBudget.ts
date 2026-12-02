import type { CreateMessageRequest, MessageParam } from './types.js'

// Deliberately an approximate local estimator, not an official tokenizer.
// CJK/Latin weights follow the published rough conversion; code and symbols vary.
export const estimateTextTokens = (text: string): number => {
  let n=0
  for(const c of text || '') {
    const x=c.codePointAt(0)!
    if ((x>=0x3400&&x<=0x9fff)||(x>=0x20000&&x<=0x323af)) n+=60
    else if(x<128) n+= ((x>=65&&x<=90)||(x>=97&&x<=122))?30:(x>=48&&x<=57)?40:(x<=32)?25:50
    else if(x>=0x1f000) n+=200
    else n+=80
  }
  return Math.ceil(n/100)
}
export const CONTEXT_LIMIT=1_000_000
export const OUTPUT_ALLOWANCE=96_000 // local planning policy, not a server guarantee
export type BudgetParts={summary:number;memory:number;recall?:number;compressedRounds?:number;sourceRaw?:number}
export type Budget = {raw:number; text:number;system:number;reminders:number;tools:number;protocol:number;summary:number;memory:number;recall:number;compressedRounds?:number;sourceRaw?:number;conversation:number;attachments:number;opaque:number;fileEstimate:number;group:string;title:boolean}
export const measureMessage=(m:MessageParam)=>{
  let text=0,attachments=0,opaque=0,protocol=6
  if(typeof m.content==='string')text=estimateTextTokens(m.content)
  else for(const b of m.content){
    protocol+=4
    if(b.type==='text')text+=estimateTextTokens(b.text)
    else if(b.type==='thinking')text+=estimateTextTokens(b.thinking)
    else if(b.type==='image'||b.type==='document')attachments++
    else if(b.type==='server_tool_use')text+=estimateTextTokens(JSON.stringify(b.input))
    else opaque++ // server-side encrypted content: never mistake ciphertext for model tokens
  }
  return {text,attachments,opaque,protocol,raw:text+protocol+attachments*800}
}
export const measureRequest=(body:CreateMessageRequest,parts?:BudgetParts):Budget=>{
  let text=0,reminders=0,attachments=0,opaque=0,protocol=16
  for(const m of body.messages){const v=measureMessage(m);if(m.role==='latest_reminder')reminders+=v.text;else text+=v.text;attachments+=v.attachments;opaque+=v.opaque;protocol+=v.protocol}
  const system=estimateTextTokens(body.system),tools=estimateTextTokens(JSON.stringify(body.tools)),fileEstimate=attachments*800
  const summary=Math.min(text+system,Math.max(0,parts?.summary??0)),memory=Math.min(text+system-summary,Math.max(0,parts?.memory??0))
  return {raw:text+system+reminders+tools+protocol+fileEstimate,text,system,reminders,tools,protocol,summary,memory,recall:Math.min(memory,Math.max(0,parts?.recall??0)),compressedRounds:parts?.compressedRounds,sourceRaw:parts?.sourceRaw,conversation:Math.max(0,text+system-summary-memory),attachments,opaque,fileEstimate,group:JSON.stringify([body.model,body.thinking.type,body.tools.map(t=>t.name),body.safety_check.level]),title:body.title?.enabled===true}
}
export type BudgetRecord={kind:string;scope?:string;status:string;usage?:{prompt_tokens:number;prompt_cache_hit_tokens:number};budget?:Budget;estimatedInput?:number;runtimeTools?:boolean;cachePrediction?:Prediction;at:number;model:string}
export const median=(v:number[])=>{const s=[...v].sort((a,b)=>a-b);return s.length?(s[Math.floor((s.length-1)/2)]!+s[Math.ceil((s.length-1)/2)]!)/2:1}
export const isSimple=(r:BudgetRecord)=>r.kind==='chat'&&r.status==='complete'&&!!r.budget&&!!r.usage&&r.runtimeTools===false&&!r.budget.title&&!r.budget.attachments&&!r.budget.opaque&&r.budget.raw>=256&&Number.isFinite(r.usage.prompt_tokens)&&r.usage.prompt_tokens>0
export const calibrate=(budget:Budget,rows:BudgetRecord[])=>{
  const samples=rows.filter(r=>isSimple(r)&&r.budget!.group===budget.group).slice(0,20).map(r=>r.usage!.prompt_tokens/r.budget!.raw).filter(x=>Number.isFinite(x)&&x>=0.25&&x<=4)
  const usable=!budget.attachments&&!budget.opaque&&!budget.title&&samples.length>=3
  const factor=usable?median(samples):1
  const estimated=Math.ceil(budget.raw*factor)
  const high= Math.ceil(budget.raw*(usable?Math.max(factor,...samples.slice(0,10)):1.25))
  return {estimated,high,factor,samples:samples.length,calibrated:usable}
}
export type Prediction={prefixShare:number;predictedRate?:number;samples:number;gapMs:number}
export const predictCache=(common:number,total:number,gapMs:number,budget:Budget,rows:BudgetRecord[],scope?:string):Prediction|undefined=>{
  if(total<=0||budget.attachments||budget.opaque||budget.title)return undefined
  const prefixShare=Math.max(0,Math.min(100,common/total*100))
  const samples=rows.filter(r=>isSimple(r)&&r.scope===scope&&r.budget!.group===budget.group&&r.cachePrediction&&r.cachePrediction.prefixShare>=50&&r.cachePrediction.gapMs<2*3600_000).slice(0,12).map(r=>Math.min(1,Math.max(0,100*r.usage!.prompt_cache_hit_tokens/r.usage!.prompt_tokens/r.cachePrediction!.prefixShare)))
  return {prefixShare,samples:samples.length,gapMs,...(samples.length>=3&&gapMs<2*3600_000?{predictedRate:prefixShare*median(samples)}:{})}
}
export const errorPercent=(estimate:number,actual:number)=>actual>0?(estimate-actual)/actual*100:undefined
