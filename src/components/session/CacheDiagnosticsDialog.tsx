import './WhiteV12.css'
import { cacheTotals, clearCacheDiagnostics, setCacheDiagnostics, useCacheDiagnostics, type RequestKind, cacheAlert, cacheFinding, setCacheAutoCheck, setCacheThreshold, setCacheMinTokens, setRawCompare, getRawCachePair } from '../../services/api/cacheDiagnostics.js'
import { saveFile } from '../../utils/saveFile.js'
import { Modal } from '../base/Modal.js'
import styles from './MemoryLibraryDialog.module.css'
import { useState } from 'react'

const names: Record<RequestKind,string> = { chat: '普通聊天', 'memory-summary': '记忆总结', auxiliary: '其他辅助 API' }
const findings:Record<ReturnType<typeof cacheFinding>,string>={'no-baseline':'无比较基准','small':'输入较短','healthy':'达到阈值','changed-options':'参数变化','changed-prefix':'前缀变化','new-input':'新增输入较多','stable-unknown':'前缀稳定 · 原因未知','stable-long-gap':'前缀稳定 · 间隔 ≥ 2h（非失效保证）'}
export const CacheDiagnosticsDialog = ({ sessionId, onClose }: { sessionId: string; onClose: () => void }) => {
  const { enabled, records, autoCheck, threshold, minTokens, rawCompare } = useCacheDiagnostics()
  const [scope,setScope] = useState('session'), [notice,setNotice] = useState('')
  const rows = records.filter(r => scope === 'all' || r.kind !== 'chat' || r.scope === sessionId)
  const alert=enabled&&autoCheck?cacheAlert(records,sessionId,threshold,minTokens):undefined
  return <Modal title="缓存与用量" closable motion="sheet" onClose={onClose} className={styles.dialog} mainClassName={styles.main}>
    <div className={styles.root}>
      <div className={styles.section}>
        <details className="white-v12-fold"><summary>诊断设置与隐私</summary>
        <label className={styles.switch}><input type="checkbox" checked={enabled} onChange={e=>setCacheDiagnostics(e.target.checked)}/> 对比相邻请求前缀</label>
        <label className={styles.switch}><input type="checkbox" checked={autoCheck} onChange={e=>setCacheAutoCheck(e.target.checked)}/> 自动识别连续低命中（当前会话）</label>
        <label>低命中阈值 <select value={threshold} onChange={e=>setCacheThreshold(Number(e.target.value))}>{[30,50,60,70,80,90].map(n=><option key={n} value={n}>{n}%</option>)}</select></label>
        <label>最小输入 Token <select value={minTokens} onChange={e=>setCacheMinTokens(Number(e.target.value))}>{[4096,8192,32768].map(n=><option key={n} value={n}>{n}</option>)}</select></label>
        {alert?<article className={styles.entry} role="alert"><strong>连续低命中提示：连续 3 次低于 {threshold}%</strong><div>加权命中率 {alert.rate?.toFixed(2)}%</div>{[...new Set(alert.findings)].map(k=><small key={k}>{findings[k]}</small>)}</article>:<small>暂无低命中告警</small>}
        <small>哈希诊断 · 无额外 API · 刷新重置比较</small>
        <label className={styles.switch}><input type="checkbox" disabled={!enabled} checked={rawCompare} onChange={e=>{if(!e.target.checked||window.confirm('临时在浏览器内存保留相邻两次请求正文，含私人记忆。不会自动写盘或导出；关闭/刷新清除。继续？'))setRawCompare(e.target.checked)}}/> 临时精确字符比较（敏感，仅内存）</label>
        <small>内存上限 8 MiB / 请求 · UTF-16 字符偏移</small>
        <div className={styles.actions}><button disabled={!rawCompare} onClick={()=>{const pair=getRawCachePair(sessionId);if(!pair){setNotice('暂无本会话完整比较数据，请先连续发送两轮。');return}if(window.confirm('此文件包含完整私人聊天、记忆与请求参数。不要上传 GitHub 或发给他人。确定导出？'))void saveFile(new File([JSON.stringify({version:1,warning:'包含私人正文；仅供本人离线检查',...pair},null,2)],'white-private-prefix-diff.json',{type:'application/json'})).catch(()=>setNotice('导出失败'))}}>单独导出敏感完整前缀</button></div>
        </details>
        {alert&&<small role="alert">连续低命中</small>}
        <select value={scope} onChange={e=>setScope(e.target.value)}><option value="session">当前会话 + 辅助请求</option><option value="all">全部请求</option></select>
        {Object.entries(names).map(([kind,name])=>{ const t=cacheTotals(rows,kind as RequestKind); return <article className={styles.entry} key={kind}><strong>{name}：{t.rate===null?'暂无用量':t.rate.toFixed(2)+'%'}</strong><small>{t.count} 次 · 输入 {t.total.toLocaleString()} · 命中 {t.hit.toLocaleString()} · 未命中 {t.miss.toLocaleString()}</small></article>})}
        <div className={styles.actions}><button onClick={()=>{void saveFile(new File([JSON.stringify({version:2,records:rows,threshold,minTokens},null,2)],'white-cache-diagnostics.json',{type:'application/json'})).catch(()=>setNotice('导出失败'))}}>导出脱敏诊断</button><button onClick={()=>{if(window.confirm('清空本地缓存诊断？不会删除聊天或记忆。'))clearCacheDiagnostics()}}>清空诊断</button></div>
        {notice&&<small>{notice}</small>}
      </div>
      <div className={styles.section}><details className="white-v12-fold"><summary>最近请求记录（{rows.length}）</summary>{!rows.length&&<small>尚无记录。</small>}{rows.map(row=><article key={row.id} className={styles.entry}>
        <strong>{names[row.kind]} · {row.label??row.model} · {row.status==='complete'?'完成':row.status==='incomplete'?'未完整结束':'失败或无最终用量'}</strong><small>{new Date(row.at).toLocaleString()} · {row.model}</small>
        {row.usage&&<div>输入 {row.usage.prompt_tokens.toLocaleString()} · 命中 {row.usage.prompt_tokens?(row.usage.prompt_cache_hit_tokens/row.usage.prompt_tokens*100).toFixed(2)+'%':'—'}</div>}
        <details className="white-v12-fold"><summary>请求详情</summary>
        {row.firstInputTokens!==undefined&&<small>首步真实输入 {row.firstInputTokens.toLocaleString()} tokens（首步）</small>}
        {row.usage&&<><div>命中率 {row.usage.prompt_tokens?(row.usage.prompt_cache_hit_tokens/row.usage.prompt_tokens*100).toFixed(2)+'%':'—'}</div><small>prompt_tokens: {row.usage.prompt_tokens.toLocaleString()}<br/>prompt_cache_hit_tokens: {row.usage.prompt_cache_hit_tokens.toLocaleString()}<br/>prompt_cache_miss_tokens: {row.usage.prompt_cache_miss_tokens.toLocaleString()}</small></>}
        {row.kind==='chat'&&autoCheck&&<small>{findings[cacheFinding(row,threshold,minTokens)]}</small>}
        {row.budget&&<small>发送前估算 {row.estimatedInput?.toLocaleString()} tokens · 未校准 {row.budget.raw.toLocaleString()} · {row.runtimeTools?'工具 · 累计计费':row.runtimeTools===undefined?'工具步骤未知':'无工具'}{row.budget.attachments||row.budget.opaque?' · 含不透明输入':''}</small>}
        {row.cachePrediction&&<small>整消息可复用前缀估算 {row.cachePrediction.prefixShare.toFixed(1)}%；{row.cachePrediction.predictedRate===undefined?'预测暂无':`经验预测 ${row.cachePrediction.predictedRate.toFixed(1)}%（${row.cachePrediction.samples} 个样本）`}</small>}
        {row.diff?<><div>首个变化：{row.diff.firstChange}</div><small>相同消息 {row.diff.commonMessages} 条；上轮 {row.diff.previousCount} 条 / 本轮 {row.diff.currentCount} 条；system {row.diff.systemChanged?'变化':'一致'}</small><small>首个消息差异角色：{row.diff.previousRole??'—'} → {row.diff.currentRole??'—'}；其他参数变化：{row.diff.optionsChanged.join('、')||'无'}</small>{typeof row.diff.previousBytes==='number'&&<small>上轮 JSON 消息字节稳定比例：{row.diff.previousBytes?((row.diff.commonBytes??0)/row.diff.previousBytes*100).toFixed(2):'—'}%；间隔 {Math.round((row.diff.requestGapMs??0)/1000)} 秒。非 Token 命中率</small>}{row.diff.exactField&&<small>字段 {row.diff.exactField} · 首个不同字符偏移 {row.diff.firstChar??'—'} · 上轮 {row.diff.previousFieldChars} 字符 / 本轮 {row.diff.currentFieldChars} 字符</small>}</>:<small>暂无比较基准</small>}
        </details>
      </article>)}</details></div>
    </div>
  </Modal>
}
