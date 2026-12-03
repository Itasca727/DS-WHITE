import { assessWindow } from '../../services/api/windowBudget.js'
import { canContinueReply } from '../../services/chat/reply.js'
import './WhiteV131.css'
import { useEffect,useMemo,useState } from 'react'
import { useCacheDiagnostics,previewCachePrediction,cacheAlert } from '../../services/api/cacheDiagnostics.js'
import { measureRequest,errorPercent,CONTEXT_LIMIT,OUTPUT_ALLOWANCE,type Prediction } from '../../services/api/requestBudget.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import { previewContextRequest } from '../../services/chat/contextPreview.js'
import { EMPTY_DRAFT,useDrafts } from '../../services/chat/drafts.js'
import { useMemoryLibrary } from '../../services/memoryLibrary.js'
import { useSettings } from '../../services/settings.js'
import type { Session,UserMessage } from '../../services/chat/types.js'
import styles from './ContextPanel.module.css'
const fmt=(n:number)=>Math.round(n).toLocaleString('en-US')
const pct=(n:number)=>n.toFixed(1)+'%'
export const ContextAccountingPanel=({session}:{session:Session})=>{
  const library=useMemoryLibrary(),settings=useSettings(),draft=useDrafts(s=>s.drafts.get(session.id)??EMPTY_DRAFT)
  const {records,enabled,autoCheck,threshold,minTokens}=useCacheDiagnostics()
  const [prediction,setPrediction]=useState<Prediction|undefined>()
  const [continuing,setContinuing]=useState(false)
  const path=useMemo(()=>getVisibleMessages(session),[session])
  const tailUser=path.at(-2),tailReply=path.at(-1)
  const canPreviewContinuation=tailUser?.role==='user'&&tailReply?.role==='assistant'&&canContinueReply(tailReply)
  // The panel is a dry run; no uploads, AI selection, summaries or chat API calls are triggered.
  const preview=useMemo(()=>{
    const q:UserMessage={id:'white-preview',role:'user',createdAt:Date.now(),content:draft.text.trim(),files:draft.attachments.map(a=>({id:a.id,serverId:'pending:'+a.id,name:a.file.name,size:a.file.size,isImage:a.isImage,mimeType:a.file.type}))}
    // Store subscriptions above intentionally invalidate the preview when memory or settings change.
    void library;void settings
    if(continuing&&tailUser?.role==='user'&&tailReply?.role==='assistant'&&canContinueReply(tailReply))return previewContextRequest(session,tailUser,tailReply.model??'deepseek-flash',tailReply.thinking??settings.thinking,tailReply.search??settings.search,path.slice(0,-2),tailReply)
    return previewContextRequest(session,q)
  },[session,draft,library,settings,continuing,path,tailUser,tailReply])
  const budget=useMemo(()=>measureRequest(preview.body,preview.parts),[preview])
  const estimate=useMemo(()=>assessWindow(preview.evidence,records,session.id),[preview,records,session.id])
  useEffect(()=>{let cancelled=false;setPrediction(undefined);if(enabled)void previewCachePrediction(preview.body,session.id,budget).then(v=>{if(!cancelled)setPrediction(v)}).catch(()=>{});return()=>{cancelled=true}},[preview,budget,session.id,records,enabled])
  const visibleIds=new Set(getVisibleMessages(session).map(m=>m.id))
  const completed=records.filter(r=>r.kind==='chat'&&r.scope===session.id&&r.status==='complete'&&r.usage&&(!r.replyId||visibleIds.has(r.replyId)))
  const last=completed[0],previous=completed[1]
  const summaryRows=records.filter(r=>r.kind==='memory-summary'&&r.scope===session.id&&r.label==='高保真上下文分批压缩'&&r.usage)
  const summaryInput=summaryRows.reduce((n,r)=>n+(r.usage?.prompt_tokens??0),0),summaryOutput=summaryRows.reduce((n,r)=>n+(r.outputTokens??0),0)
  const changedCompression=last?.budget?.compressedRounds!==undefined&&previous?.budget?.compressedRounds!==undefined&&last.budget.compressedRounds>previous.budget.compressedRounds&&last.budget.group===previous.budget.group&&last.runtimeTools===false&&previous.runtimeTools===false&&!last.budget.attachments&&!previous.budget.attachments&&!last.budget.opaque&&!previous.budget.opaque&&!last.budget.title&&!previous.budget.title
  const actual=last?.usage?.prompt_tokens,err=last?.estimatedInput!==undefined&&actual!==undefined&&!last.runtimeTools?errorPercent(last.estimatedInput,actual):undefined
  const ratio=estimate.estimated/CONTEXT_LIMIT,level=estimate.high+OUTPUT_ALLOWANCE>CONTEXT_LIMIT?'danger':ratio>.7?'warn':'normal'
  const alert=enabled&&autoCheck?cacheAlert(records,session.id,threshold,minTokens):undefined
  const left=Math.max(0,CONTEXT_LIMIT-estimate.high-OUTPUT_ALLOWANCE)
  const hit=actual&&last?.usage?pct(last.usage.prompt_cache_hit_tokens/actual*100):'—'
  const metric=(label:string,value:string|number)=><div key={label}><small>{label}</small><strong>{value}</strong></div>
  return <section className={styles.card+' w131-account'}>
    <div className="w131-head"><span className={styles.label}>{continuing&&canPreviewContinuation?'续写预估':'下一轮输入预估'}</span><small>{preview.body.model}</small></div>
    <div className={styles.big}><span className={styles.bigNumber}>{fmt(estimate.estimated)}</span><span className={styles.bigUnit}>tokens</span></div>
    <div className={styles.meter}><div className={styles.meterFill+' '+styles[`meter_${level}`]} style={{width:`${Math.min(100,Math.max(0,ratio*100))}%`}}/></div>
    <div className={styles.meterLegend}><span>已用 {pct(ratio*100)}</span><span>1M</span></div>
    <div className="w131-metrics">{metric('原文轮次',preview.live)}{metric('归档轮次',preview.compressed)}{metric('排除轮次',preview.excluded)}</div>
    <div className="w131-divider"/>
    <div className="w131-head"><b>上次真实请求</b>{alert&&<small role="alert">低命中</small>}</div>
    <div className="w131-metrics">{metric('计费输入',actual===undefined?'—':fmt(actual))}{metric('缓存命中',last?.usage?fmt(last.usage.prompt_cache_hit_tokens):'—')}{metric('命中率',hit)}</div>
    <div className="w131-head"><b>窗口风险</b><span className={level==='danger'?'w131-warning':'w131-muted'}>{level==='danger'?'接近上限':level==='warn'?'注意':'正常'}</span></div>
    <div className="w131-metrics">{metric('保守预算',fmt(estimate.high))}{metric('输出预留',fmt(OUTPUT_ALLOWANCE))}{metric('预计剩余',fmt(left))}</div>
    <progress aria-label="风险预算" max={CONTEXT_LIMIT} value={Math.min(CONTEXT_LIMIT,estimate.high+OUTPUT_ALLOWANCE)}/>
    {canPreviewContinuation&&<label className="w131-check"><input type="checkbox" checked={continuing} onChange={e=>setContinuing(e.target.checked)}/> 续写预览</label>}
    <div className="w131-actions">{preview.pending&&<small>待整理 · 原文计量</small>}{preview.smart&&<small>智能检索未执行</small>}{(budget.attachments>0||budget.opaque>0)&&<small>含不透明输入</small>}</div>
    <details className="w131-library"><summary>用量明细</summary>
      <div className="w131-head"><b>输入构成</b><small>未校准估算</small></div>
      <div className="w131-breakdown">{[['原文 / system',budget.conversation],['摘要',budget.summary],['长期记忆',budget.memory-budget.recall],['原文召回',budget.recall],['提醒',budget.reminders],['工具 / 协议',budget.tools+budget.protocol],['附件 / 网页',estimate.opaqueEstimate]].map(([name,n])=><div key={String(name)}><span>{name}</span><b>{fmt(Number(n))}</b><progress max={Math.max(1,budget.raw,Number(n))} value={Math.max(0,Number(n))}/></div>)}</div>
      <div className="w131-metrics">{metric('有效轮次',preview.total)}{metric('未发送',preview.unsent)}{metric('召回片段',preview.recall)}</div>
      {preview.compressed>0&&<div className="w131-head"><small>归档原文 → 摘要</small><b>{fmt(preview.rawCovered)} → {fmt(budget.summary)} t</b></div>}
      <div className="w131-head"><b>校准</b><small>{estimate.calibrated?'已校准':'未校准'}</small></div>
      <div className="w131-metrics">{metric('样本',estimate.samples)}{metric('系数',estimate.factor.toFixed(3))}{metric('上轮误差',err===undefined?'—':pct(err))}</div>
      {(budget.attachments>0||budget.opaque>0)&&<><div className="w131-head"><b>不透明输入</b><small>{estimate.legacy?'含旧用量参考':'风险估算'}</small></div><div className="w131-metrics">{metric('图片',estimate.images)}{metric('文档',estimate.documents)}{metric('历史网页',estimate.webpages)}{metric('估算',fmt(estimate.opaqueEstimate))}{metric('风险',fmt(estimate.opaqueHigh))}{metric('历史匹配',estimate.matched)}</div></>}
      <div className="w131-head"><b>上轮用量</b><small>{last?.runtimeTools?'累计计费':last?.runtimeTools===undefined?'工具未知':last.budget?.title?'含标题':'普通请求'}</small></div>
      <div className="w131-metrics">{metric('首步输入',last?.firstInputTokens===undefined?'—':fmt(last.firstInputTokens))}{metric('未命中',last?.usage?fmt(last.usage.prompt_cache_miss_tokens):'—')}{metric('输出',last?.outputTokens===undefined?'—':fmt(last.outputTokens))}{metric('发送前估算',last?.estimatedInput===undefined?'—':fmt(last.estimatedInput))}{metric('窗口参考',actual!==undefined&&last?.runtimeTools===false&&!last.budget?.title?pct(actual/CONTEXT_LIMIT*100):'—')}{metric('预测偏差',last?.cachePrediction?.predictedRate!==undefined&&actual?(last.cachePrediction.predictedRate-last.usage!.prompt_cache_hit_tokens/actual*100).toFixed(1)+' pp':'—')}</div>
      <div className="w131-head"><b>整理用量</b><small>最近 120 条记录</small></div><div className="w131-metrics">{metric('请求',summaryRows.length)}{metric('输入',fmt(summaryInput))}{metric('输出',fmt(summaryOutput))}</div>
      {changedCompression&&last?.usage&&previous?.usage&&<div className="w131-head"><small>相邻输入变化</small><b>{fmt(previous.usage.prompt_tokens)} → {fmt(last.usage.prompt_tokens)}</b></div>}
      <div className="w131-head"><b>缓存预测</b><small>非保证</small></div><div className="w131-metrics">{metric('可复用前缀',prediction?pct(prediction.prefixShare):'—')}{metric('预测命中',prediction?.predictedRate===undefined?'—':pct(prediction.predictedRate))}{metric('样本',prediction?.samples??0)}</div>
    </details>
  </section>
}
