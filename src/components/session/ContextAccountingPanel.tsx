import { assessWindow } from '../../services/api/windowBudget.js'
import { canContinueReply } from '../../services/chat/reply.js'
import './WhiteV12.css'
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
  return <section className={styles.card}>
    <div className={styles.label}>{continuing&&canPreviewContinuation?'续写输入 · 本地预估':'下一轮输入 · 本地预估'}</div>
    {canPreviewContinuation&&<label className={styles.stackNote}><input type="checkbox" checked={continuing} onChange={e=>setContinuing(e.target.checked)}/> 预览续写最后一条回复</label>}
    <div className={styles.big}><span className={styles.bigNumber}>{fmt(estimate.estimated)}</span><span className={styles.bigUnit}>tokens</span></div>
    <div className={styles.meter}><div className={styles.meterFill+' '+styles[`meter_${level}`]} style={{width:`${Math.min(100,Math.max(0,ratio*100))}%`}}/></div>
    <div className={styles.meterLegend}><span>预计输入 {pct(ratio*100)} / 1M</span><span>{preview.body.model}</span></div>
    <div className={styles.tags}><span className={styles.tag}>原文 {preview.live} 轮</span><span className={styles.tag+' '+styles.tagAccent}>归档 {preview.compressed} 轮</span><span className={styles.tag}>排除 {preview.excluded} 轮</span></div>
    <div className="white-v12-metrics"><div><small>上轮真实输入</small><strong>{actual===undefined?'—':fmt(actual)}</strong></div><div><small>真实缓存命中</small><strong>{actual&&last?.usage?pct(last.usage.prompt_cache_hit_tokens/actual*100):'—'}</strong></div></div>
    {alert&&<p role="alert" className={styles.stackNote}>缓存连续低命中，请查看诊断。</p>}
    {preview.pending&&<p className={styles.stackNote}>有待整理历史 · 仍按原文估算</p>}
    {(level==='danger'||budget.attachments>0||budget.opaque>0)&&<p role="alert" className={styles.stackNote}>{level==='danger'?'接近规划容量上限。':'含附件或不可见工具内容。'} 请展开详细用量确认；估算并非硬上限。</p>}
    <details className="white-v12-fold"><summary>详细用量与预测</summary>
    <div className={styles.stackNote}>窗口风险预算 {fmt(estimate.high)} · 输出规划预留 {fmt(OUTPUT_ALLOWANCE)} · 预留后剩余 {fmt(Math.max(0,CONTEXT_LIMIT-estimate.high-OUTPUT_ALLOWANCE))}（非保证上限）</div>
    <div className={styles.stackNote}>{estimate.calibrated?`已用 ${estimate.samples} 个同会话、模型、语言类型、记忆配置样本校准，系数 ${estimate.factor.toFixed(3)}`:`未校准：可用样本 ${estimate.samples}，至少需要 3 个同组纯文本完整请求。`}</div>
    {(budget.attachments>0||budget.opaque>0)&&<p role="alert" className={styles.stackNote}>图片 {estimate.images} · 文档 {estimate.documents} · 历史网页 {estimate.webpages}。不可见开销估算 {fmt(estimate.opaqueEstimate)}，风险参考 {fmt(estimate.opaqueHigh)}。已匹配历史输入 {estimate.matched} 项{estimate.legacy?'（另参考旧版非工具真实用量）':''}。文档解析与密文长度均不能精确分词。</p>}
    {preview.smart&&<p className={styles.stackNote}>智能检索尚未真正运行：本地预览不包含本轮 AI 语义筛选新增结果。</p>}
    {preview.pending&&<p className={styles.stackNote}>手动摘要尚未完成；现在仍按原文估算。自动压缩也可能在发送时改变输入。</p>}
    <div className={styles.resultText}><strong>未校准的输入组成（近似 Token）</strong>
      <div>原文、基础 system 等 {fmt(budget.conversation)}</div><div>压缩摘要 {fmt(budget.summary)} · 长期记忆 {fmt(budget.memory-budget.recall)} · 原文召回 {fmt(budget.recall)}</div><div>提醒 {fmt(budget.reminders)} · 工具声明及协议 {fmt(budget.tools+budget.protocol)} · V13 附件／网页估算 {fmt(estimate.opaqueEstimate)}</div>
      <div>当前分支有效问答 {preview.total} 轮：原文 {preview.live} · 已压缩 {preview.compressed} · 排除 {preview.excluded} · 无可发送内容 {preview.unsent}。</div><div>预计额外召回 {preview.recall} 个片段（重叠统计）。</div>
      {preview.compressed>0&&<div>已压缩原文正文约 {fmt(preview.rawCovered)} → 当前摘要约 {fmt(budget.summary)}；不等于实际节省量。</div>}
    </div>
    <div className={styles.resultText}><strong>上次完成请求（当前分支优先，旧记录可能未标记回复）</strong>
      {actual!==undefined&&last?.usage?<>{last.firstInputTokens!==undefined&&<div>首步真实输入 {fmt(last.firstInputTokens)}（窗口参考；不与最终 usage 相加）</div>}<div>API 计费输入 {fmt(actual)} · 命中 {fmt(last.usage.prompt_cache_hit_tokens)} · 实际命中率 {actual?pct(last.usage.prompt_cache_hit_tokens/actual*100):'—'}</div><div>{last.runtimeTools?'实际有联网/工具步骤，usage 是累计计费，不是单步窗口占用。':last.runtimeTools===undefined?'旧记录未识别工具步骤，不用于校准。':last.budget?.title?'含自动标题，真实单步占用未确认。':`输入占窗口参考 ${pct(actual/CONTEXT_LIMIT*100)}`}</div>{last.outputTokens!==undefined&&<div>API 输出 {fmt(last.outputTokens)}（不是下轮一定回传的文本）</div>}{err!==undefined&&last.runtimeTools===false&&<div>当时发送前估算 {fmt(last.estimatedInput!)} · 相对误差 {err>=0?'+':''}{pct(err)}</div>}{last.cachePrediction?.predictedRate!==undefined&&actual>0&&<div>当时缓存预测 {pct(last.cachePrediction.predictedRate)} · 预测偏差 { (last.cachePrediction.predictedRate-last.usage.prompt_cache_hit_tokens/actual*100).toFixed(1)} 个百分点</div>}</>:<div>暂无完成请求的 API 用量；聊天后自动记录。</div>}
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
    </details>
  </section>
}
