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
 return <details className="w14-trace"><summary>AI 实际看到了什么 · {records.length+recalls.length} 条{legacy?'（本轮）':''}</summary><div className="w14-trace-card"><details><summary>本地请求预览</summary>{message.requestPreview?<div style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>
 <b>本轮原话</b><div>{message.requestPreview.question}</div>
 <b>压缩摘要</b><div>{message.requestPreview.summary||'无'}</div>
 {t.calls>0&&<div>AI 筛选候选 ID · {message.requestPreview.selected.join("、")||"无"}。实际发送见下方明细。</div>}
 <div>历史工具 · {message.requestPreview.tools.join('、')||'无'} · 本轮调用 · {message.blocks.flatMap(b=>b.type==='server_tool_use'?[b.name]:[]).join('、')||'无'}</div>
 <small>预计输入上界 {message.requestPreview.estimate} tokens。网页签名对应的服务端正文无法在本地核实。</small>
 {message.memoryArchive?.entries.map(e=><div key={e.id}>{e.scope} · {e.reason} · {e.text.length} 字符</div>)}
 {t.notes.map((n,i)=><div key={i}>{n}</div>)}
 </div>:<small>此回复未记录请求预览</small>}</details><div className="w14-metrics">{metric('本轮新增',current.length)}{metric('历史复用',legacy?'—':history.length)}{metric('原文召回',recalls.length)}{metric('注入',({standard:'标准',natural:'自然',pure:'纯净'})[t.injection])}{metric('检索',t.retrieval==='smart'?'AI':t.retrieval==='all'?'全量':'本地')}{metric('额外 API',t.calls)}{metric('摘要字数',t.summaryChars)}{metric('疑似参考',matches)}{metric('无法确认',records.length-matches)}</div>{t.selection&&<small>AI 筛选 · {t.selection==='success'?'成功':t.selection==='partial'?'部分降级':'本地降级'}</small>}<details><summary>调用明细（{records.length+recalls.length}）</summary>{records.map(e=><details key={e.id}><summary>{current.some(x=>x.id===e.id)?'新增':'历史'} · {quoteEvidence(reply,e.text)?'疑似参考':'未确认'}</summary><div>{e.text}{!current.some(x=>x.id===e.id)?' …':''}</div></details>)}{recalls.map((e,i)=><details key={e.userId+':'+i}><summary>原文召回</summary><div>{e.text}</div></details>)}</details>{message.status!=='done'&&<small>未确认送达</small>}</div></details>
}
