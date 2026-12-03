import type { AssistantMessage } from '../../services/chat/types.js'
import { getReplyText } from '../../services/chat/reply.js'
import { quoteEvidence } from '../../services/memoryV14.js'
import '../session/WhiteV14.css'
export const MemoryTraceV14=({message}:{message:AssistantMessage})=>{
 const t=message.memoryTrace;if(!t)return null
 const current=[...t.fixed,...(message.memoryArchive?.entries??[]).map(e=>({...e,tier:e.tier??'archive'}))],history=t.reused??[],recalls=message.compactionRecall??[]
 const records=[...new Map([...current,...history].map(e=>[e.id,e])).values()],reply=getReplyText(message)
 const matches=records.filter(e=>quoteEvidence(reply,e.text)).length
 const legacy=t.reused===undefined
 const metric=(name:string,n:number|string)=><div><small>{name}</small><b>{n}</b></div>
 return <details className="w14-trace"><summary>记忆调用 · {records.length+recalls.length} 条{legacy?'（本轮）':''}</summary><div className="w14-trace-card"><div className="w14-metrics">{metric('本轮新增',current.length)}{metric('历史复用',legacy?'—':history.length)}{metric('原文召回',recalls.length)}{metric('注入',({standard:'标准',natural:'自然',pure:'纯净'})[t.injection])}{metric('检索',t.retrieval==='smart'?'AI':t.retrieval==='all'?'全量':'本地')}{metric('额外 API',t.calls)}{metric('摘要字数',t.summaryChars)}{metric('疑似参考',matches)}{metric('无法确认',records.length-matches)}</div>{t.selection&&<small>AI 筛选 · {t.selection==='success'?'成功':t.selection==='partial'?'部分降级':'本地降级'}</small>}<details><summary>调用明细（{records.length+recalls.length}）</summary>{records.map(e=><details key={e.id}><summary>{current.some(x=>x.id===e.id)?'新增':'历史'} · {quoteEvidence(reply,e.text)?'疑似参考':'未确认'}</summary><div>{e.text}{!current.some(x=>x.id===e.id)?' …':''}</div></details>)}{recalls.map((e,i)=><details key={e.userId+':'+i}><summary>原文召回</summary><div>{e.text}</div></details>)}</details>{message.status!=='done'&&<small>未确认送达</small>}</div></details>
}
