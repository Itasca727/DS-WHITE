import { useEffect,useMemo,useState } from 'react'
import { useCacheDiagnostics,previewCachePrediction,cacheAlert } from '../../services/api/cacheDiagnostics.js'
import { measureRequest,calibrate,errorPercent,CONTEXT_LIMIT,OUTPUT_ALLOWANCE,type Prediction } from '../../services/api/requestBudget.js'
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
  // The panel is a dry run; no uploads, AI selection, summaries or chat API calls are triggered.
  const preview=useMemo(()=>{
    const q:UserMessage={id:'white-preview',role:'user',createdAt:Date.now(),content:draft.text.trim(),files:draft.attachments.map(a=>({id:a.id,serverId:'pending:'+a.id,name:a.file.name,size:a.file.size,isImage:a.isImage,mimeType:a.file.type}))}
    // Store subscriptions above intentionally invalidate the preview when memory or settings change.
    void library;void settings
    return previewContextRequest(session,q)
  },[session,draft,library,settings])
  const budget=useMemo(()=>measureRequest(preview.body,preview.parts),[preview])
  const estimate=useMemo(()=>calibrate(budget,records),[budget,records])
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
  return <section className={styles.card}>
    <div className={styles.label}>V11 · 下一轮本地预估（不是服务端实测）</div>
    <div className={styles.big}><span className={styles.bigNumber}>{fmt(estimate.estimated)}</span><span className={styles.bigUnit}>tokens</span></div>
    <div className={styles.meter}><div className={styles.meterFill+' '+styles[`meter_${level}`]} style={{width:`${Math.min(100,Math.max(0,ratio*100))}%`}}/></div>
    <div className={styles.meterLegend}><span>预计输入 {pct(ratio*100)} / 1M</span><span>{preview.body.model}</span></div>
    <div className={styles.stackNote}>本地保守参考 {fmt(estimate.high)} · 输出规划预留 {fmt(OUTPUT_ALLOWANCE)} · 预留后剩余 {fmt(Math.max(0,CONTEXT_LIMIT-estimate.high-OUTPUT_ALLOWANCE))}（非保证上限）</div>
    <div className={styles.stackNote}>{estimate.calibrated?`已用 ${estimate.samples} 个同配置普通聊天样本校准，系数 ${estimate.factor.toFixed(3)}`:`未校准：可用样本 ${estimate.samples}，至少需要 3 个无附件、无实际工具调用的完整请求。`}</div>
    {(budget.attachments>0||budget.opaque>0)&&<p role="alert" className={styles.stackNote}>附件 {budget.attachments} 个、不可见服务端内容 {budget.opaque} 块。每附件 800 仅占位估算，真实解析可能大得多；不要用此值保证不会超窗。</p>}
    {preview.smart&&<p className={styles.stackNote}>智能检索尚未真正运行：本地预览不包含本轮 AI 语义筛选新增结果。</p>}
    {preview.pending&&<p className={styles.stackNote}>手动摘要尚未完成；现在仍按原文估算。自动压缩也可能在发送时改变输入。</p>}
    <div className={styles.resultText}><strong>未校准的输入组成（近似 Token）</strong>
      <div>原文、基础 system 等 {fmt(budget.conversation)}</div><div>压缩摘要 {fmt(budget.summary)} · 长期记忆 {fmt(budget.memory-budget.recall)} · 原文召回 {fmt(budget.recall)}</div><div>提醒 {fmt(budget.reminders)} · 工具声明及协议 {fmt(budget.tools+budget.protocol)} · 附件占位 {fmt(budget.fileEstimate)}</div>
      <div>当前分支有效问答 {preview.total} 轮：原文 {preview.live} · 已压缩 {preview.compressed} · 排除 {preview.excluded} · 无可发送内容 {preview.unsent}。</div><div>预计额外召回 {preview.recall} 个片段（重叠统计）。</div>
      {preview.compressed>0&&<div>已压缩原文正文约 {fmt(preview.rawCovered)} → 当前摘要约 {fmt(budget.summary)}；不等于实际节省量。</div>}
    </div>
    <div className={styles.resultText}><strong>上次完成请求（当前分支优先，旧记录可能未标记回复）</strong>
      {actual!==undefined&&last?.usage?<><div>API 计费输入 {fmt(actual)} · 命中 {fmt(last.usage.prompt_cache_hit_tokens)} · 实际命中率 {actual?pct(last.usage.prompt_cache_hit_tokens/actual*100):'—'}</div><div>{last.runtimeTools?'实际有联网/工具步骤，usage 是累计计费，不是单步窗口占用。':last.runtimeTools===undefined?'旧记录未识别工具步骤，不用于校准。':last.budget?.title?'含自动标题，真实单步占用未确认。':`输入占窗口参考 ${pct(actual/CONTEXT_LIMIT*100)}`}</div>{last.outputTokens!==undefined&&<div>API 输出 {fmt(last.outputTokens)}（不是下轮一定回传的文本）</div>}{err!==undefined&&last.runtimeTools===false&&<div>当时发送前估算 {fmt(last.estimatedInput!)} · 相对误差 {err>=0?'+':''}{pct(err)}</div>}{last.cachePrediction?.predictedRate!==undefined&&actual>0&&<div>当时缓存预测 {pct(last.cachePrediction.predictedRate)} · 预测偏差 { (last.cachePrediction.predictedRate-last.usage.prompt_cache_hit_tokens/actual*100).toFixed(1)} 个百分点</div>}</>:<div>暂无完成请求的 API 用量；聊天后自动记录。</div>}
    </div>
    <div className={styles.resultText}><strong>压缩用量记录（最近 120 条诊断记录范围）</strong>
      {summaryRows.length?<div>已记录压缩请求 {summaryRows.length} 次 · API 输入 {fmt(summaryInput)} · 输出 {fmt(summaryOutput)} tokens；未估算实际扣费金额。</div>:<div>暂无本会话带归属的压缩用量。旧版记录不会被追溯修改。</div>}
      {changedCompression&&last?.usage&&previous?.usage?<div>压缩轮数增加后，两次相邻普通请求的真实输入 {fmt(previous.usage.prompt_tokens)} → {fmt(last.usage.prompt_tokens)}，净变化 {fmt(last.usage.prompt_tokens-previous.usage.prompt_tokens)} tokens（也包含新对话和记忆变化，不是纯压缩节省）。</div>:<div>暂无可比较的压缩前后普通请求；不虚构实际节省量。</div>}
    </div>
    <div className={styles.resultText}><strong>下一轮缓存预测（非保证）</strong>
      {prediction?<><div>可复用整消息前缀估算 {pct(prediction.prefixShare)}</div><div>{prediction.predictedRate===undefined?'实际命中率预测样本不足或间隔过长':`经验预测 ${pct(prediction.predictedRate)}（${prediction.samples} 个本会话同配置样本）`}</div></>:<div>暂无可比较请求、参数变化、附件/工具内容不透明或诊断关闭。</div>}
      {alert&&<p role="alert">连续低命中：最近 3 次符合告警条件，请打开缓存诊断。</p>}
    </div>
    <p className={styles.stackNote}>客户端近似分词；实际 tokenizer、服务端模板、工具结果和文档解析不可完全离线获知。下一轮预览不发送任何请求，不花 API 额度。</p>
  </section>
}
