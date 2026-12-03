// Metadata only; no new injection instructions or private storage keys.
export type Importance='S'|'A'|'B'|'C'
export type MemoryMeta={importance:Importance;title?:string;people?:string[];events?:string[];tags?:string[];related?:string[];from?:number;to?:number;kind?:'event'|'diary'|'theme';origin?:{sessionId:string;key:string};status?:'active'|'outdated'|'conflict';supersedes?:string[]}
export const levels=['S','A','B','C'] as const
export const normalMeta=(v:unknown):MemoryMeta|undefined=>{
 if(!v||typeof v!=='object')return undefined
 const x=v as Partial<MemoryMeta>, arr=(a:unknown,max=20)=>Array.isArray(a)?[...new Set(a.filter((s):s is string=>typeof s==='string'&&!!s.trim()).map(s=>s.trim().slice(0,200)))].slice(0,max):undefined
 const time=(t:unknown)=>typeof t==='number'&&Number.isFinite(t)&&t>=0?t:undefined
 return {importance:levels.includes(x.importance as Importance)?x.importance!:'B',title:typeof x.title==='string'?x.title.trim().slice(0,120):undefined,people:arr(x.people),events:arr(x.events),tags:arr(x.tags),related:arr(x.related,40),from:time(x.from),to:time(x.to),kind:x.kind==='diary'||x.kind==='theme'?x.kind:'event',origin:x.origin&&typeof x.origin.sessionId==='string'&&typeof x.origin.key==='string'?{sessionId:x.origin.sessionId.slice(0,200),key:x.origin.key.slice(0,200)}:undefined,status:x.status==='outdated'||x.status==='conflict'?x.status:'active',supersedes:arr(x.supersedes,40)}
}
// Exact-match source keys are local only. Import creates new independent copies.
export type EventCandidate={text:string;meta:MemoryMeta;quotes:string[]}
export function parseEventCandidate(raw:string):EventCandidate{
 const p=JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'')) as {text?:unknown;importance?:unknown;title?:unknown;people?:unknown;events?:unknown;tags?:unknown;quotes?:unknown}
 if(!p||typeof p.text!=='string'||!p.text.trim()||!levels.includes(p.importance as Importance))throw Error('候选格式错误')
 const text=p.text.trim()
 const quotes=Array.isArray(p.quotes)?p.quotes.filter((q):q is string=>typeof q==='string'&&!!q.trim()).slice(0,16):[]
 if(quotes.some(q=>!text.includes(q)))throw Error('候选缺少所列原话')
 return {text,meta:normalMeta(p)!,quotes}
}
export function netGain(before:number,after:number){return before-after-24}
export function validGain(before:number,after:number){return Number.isFinite(before)&&Number.isFinite(after)&&before>0&&after>0&&netGain(before,after)>=Math.max(40,Math.ceil(before*.15))}
export type RetrievalDecision={status:'success'|'failed'|'partial';fallbackIds?:string[]}
export function localAllowed(policy:RetrievalDecision|undefined,id:string){return !policy||policy.status==='failed'||policy.status==='partial'&&!!policy.fallbackIds?.includes(id)}
export type Importable={id:string;libraryId:string;meta?:MemoryMeta}
export function remapMeta(meta:MemoryMeta|undefined,ids:ReadonlyMap<string,string>){return meta?{...meta,origin:undefined,related:meta.related?.flatMap(id=>ids.has(id)?[ids.get(id)!]:[]),supersedes:meta.supersedes?.flatMap(id=>ids.has(id)?[ids.get(id)!]:[])}:undefined}
export function linkedMeta(a:MemoryMeta|undefined,b:MemoryMeta|undefined,aid:string,bid:string){if(!a||!b)return false;if(a.related?.includes(bid)||b.related?.includes(aid))return true;return [...(a.people??[]),...(a.events??[]),...(a.tags??[])].some(x=>x.length>=2&&[...(b.people??[]),...(b.events??[]),...(b.tags??[])].includes(x))}
export function semanticChunks(text:string){const a=Array.from(text),out:string[]=[];for(let i=0;i<a.length;i+=240){out.push(a.slice(i,i+280).join(''));if(i+280>=a.length)break}return out}
export function quoteEvidence(reply:string,memory:string){const s=reply.replace(/\s/g,''),m=memory.replace(/\s/g,'');if(m.length<12)return false;for(let i=0;i+12<=m.length;i+=6){const part=m.slice(i,i+12);if(s.includes(part)&&/\p{L}/u.test(part))return true}return false}
