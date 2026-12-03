import './WhiteV12.css'
import { cacheTotals, clearCacheDiagnostics, setCacheDiagnostics, useCacheDiagnostics, type RequestKind, cacheAlert, cacheFinding, setCacheAutoCheck, setCacheThreshold, setCacheMinTokens, setRawCompare, getRawCachePair } from '../../services/api/cacheDiagnostics.js'
import { saveFile } from '../../utils/saveFile.js'
import { Modal } from '../base/Modal.js'
import styles from './MemoryLibraryDialog.module.css'
import { useState } from 'react'

const names: Record<RequestKind,string> = { chat: '普通聊天', 'memory-summary': '记忆总结', auxiliary: '其他辅助 API' }
const findings:Record<ReturnType<typeof cacheFinding>,string>={'no-baseline':'无有效相邻请求基准','small':'输入较短，不判定异常','healthy':'达到自设阈值（不是服务端保证）','changed-options':'请求参数变化，可能影响缓存开头','changed-prefix':'客户端前缀变化，检查首个差异','new-input':'本轮新增输入较多，低命中可能正常','stable-unknown':'客户端前缀稳定；服务端命中不足，原因未确定（可能未落盘、被清理、服务端模板或工具等）','stable-long-gap':'客户端前缀稳定，但相邻请求间隔至少 2 小时，可能是服务端缓存被清理；2 小时仅是提示阈值，不是官方失效时间'}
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
        {alert?<article className={styles.entry} role="alert"><strong>连续低命中提示：连续 3 次低于 {threshold}%</strong><div>加权命中率 {alert.rate?.toFixed(2)}%</div>{[...new Set(alert.findings)].map(k=><small key={k}>{findings[k]}</small>)}</article>:<small>尚无连续三次满足告警条件的低命中记录（首次请求、短输入、失败及辅助请求不参与）。</small>}
        <small>默认只保存哈希比较结果、用量及位置；不保存正文或 API Key。不额外调用 API。刷新会重置内存比较基准。字节比例不等于服务端 Token 命中率。</small>
        <label className={styles.switch}><input type="checkbox" disabled={!enabled} checked={rawCompare} onChange={e=>{if(!e.target.checked||window.confirm('临时在浏览器内存保留相邻两次请求正文，含私人记忆。不会自动写盘或导出；关闭/刷新清除。继续？'))setRawCompare(e.target.checked)}}/> 临时精确字符比较（敏感，仅内存）</label>
        <small>开启后在同一会话连续聊天两轮。每次请求最多 8 MiB；超过上限仍可比较哈希。字符位置为单个序列化 JSON 字段内从 0 开始的 UTF-16 偏移，不是 Token 位置。</small>
        <div className={styles.actions}><button disabled={!rawCompare} onClick={()=>{const pair=getRawCachePair(sessionId);if(!pair){setNotice('暂无本会话完整比较数据，请先连续发送两轮。');return}if(window.confirm('此文件包含完整私人聊天、记忆与请求参数。不要上传 GitHub 或发给他人。确定导出？'))void saveFile(new File([JSON.stringify({version:1,warning:'包含私人正文；仅供本人离线检查',...pair},null,2)],'white-private-prefix-diff.json',{type:'application/json'})).catch(()=>setNotice('导出失败'))}}>单独导出敏感完整前缀</button></div>
        </details>
        {alert&&<small role="alert">连续低命中，请展开诊断设置查看原因。</small>}
        <select value={scope} onChange={e=>setScope(e.target.value)}><option value="session">当前会话聊天 + 全部辅助请求</option><option value="all">全部会话与辅助请求</option></select>
        {Object.entries(names).map(([kind,name])=>{ const t=cacheTotals(rows,kind as RequestKind); return <article className={styles.entry} key={kind}><strong>{name}：{t.rate===null?'暂无用量':t.rate.toFixed(2)+'%'}</strong><small>{t.count} 次已完成且有最终用量的请求 · 输入 {t.total.toLocaleString()} · 命中 {t.hit.toLocaleString()} · 未命中 {t.miss.toLocaleString()}</small></article>})}
        <div className={styles.actions}><button onClick={()=>{void saveFile(new File([JSON.stringify({version:2,records:rows,threshold,minTokens},null,2)],'white-cache-diagnostics.json',{type:'application/json'})).catch(()=>setNotice('导出失败'))}}>导出脱敏诊断</button><button onClick={()=>{if(window.confirm('清空本地缓存诊断？不会删除聊天或记忆。'))clearCacheDiagnostics()}}>清空诊断</button></div>
        {notice&&<small>{notice}</small>}
      </div>
      <div className={styles.section}><details className="white-v12-fold"><summary>最近请求记录（{rows.length}）</summary>{!rows.length&&<small>尚无记录。</small>}{rows.map(row=><article key={row.id} className={styles.entry}>
        <strong>{names[row.kind]} · {row.label??row.model} · {row.status==='complete'?'完成':row.status==='incomplete'?'未完整结束':'失败或无最终用量'}</strong><small>{new Date(row.at).toLocaleString()} · {row.model}</small>
        {row.usage&&<div>输入 {row.usage.prompt_tokens.toLocaleString()} · 命中 {row.usage.prompt_tokens?(row.usage.prompt_cache_hit_tokens/row.usage.prompt_tokens*100).toFixed(2)+'%':'—'}</div>}
        <details className="white-v12-fold"><summary>请求详情</summary>
        {row.firstInputTokens!==undefined&&<small>首步真实输入 {row.firstInputTokens.toLocaleString()} tokens（单步窗口参考，不重复计费）</small>}
        {row.usage&&<><div>命中率 {row.usage.prompt_tokens?(row.usage.prompt_cache_hit_tokens/row.usage.prompt_tokens*100).toFixed(2)+'%':'—'}</div><small>prompt_tokens: {row.usage.prompt_tokens.toLocaleString()}<br/>prompt_cache_hit_tokens: {row.usage.prompt_cache_hit_tokens.toLocaleString()}<br/>prompt_cache_miss_tokens: {row.usage.prompt_cache_miss_tokens.toLocaleString()}</small></>}
        {row.kind==='chat'&&autoCheck&&<small>{findings[cacheFinding(row,threshold,minTokens)]}</small>}
        {row.budget&&<small>发送前估算 {row.estimatedInput?.toLocaleString()} tokens · 未校准 {row.budget.raw.toLocaleString()} · {row.runtimeTools?'存在实际工具步骤，API 用量为累计计费':row.runtimeTools===undefined?'工具步骤未知':'未发现实际工具步骤'}{row.budget.attachments||row.budget.opaque?' · 含不透明输入':''}</small>}
        {row.cachePrediction&&<small>整消息可复用前缀估算 {row.cachePrediction.prefixShare.toFixed(1)}%；{row.cachePrediction.predictedRate===undefined?'经验预测样本不足或间隔过长':`经验预测 ${row.cachePrediction.predictedRate.toFixed(1)}%（${row.cachePrediction.samples} 个样本）`}</small>}
        {row.diff?<><div>首个变化：{row.diff.firstChange}</div><small>相同消息 {row.diff.commonMessages} 条；上轮 {row.diff.previousCount} 条 / 本轮 {row.diff.currentCount} 条；system {row.diff.systemChanged?'变化':'一致'}</small><small>首个消息差异角色：{row.diff.previousRole??'—'} → {row.diff.currentRole??'—'}；其他参数变化：{row.diff.optionsChanged.join('、')||'无'}</small>{typeof row.diff.previousBytes==='number'&&<small>上轮 JSON 消息字节稳定比例：{row.diff.previousBytes?((row.diff.commonBytes??0)/row.diff.previousBytes*100).toFixed(2):'—'}%；间隔 {Math.round((row.diff.requestGapMs??0)/1000)} 秒。不是 Token 命中率。</small>}{row.diff.exactField&&<small>字段 {row.diff.exactField} · 首个不同字符偏移 {row.diff.firstChar??'—'} · 上轮 {row.diff.previousFieldChars} 字符 / 本轮 {row.diff.currentFieldChars} 字符</small>}</>:<small>暂无同类相邻请求比较基准（或诊断关闭 / 无法计算哈希）。</small>}
        </details>
      </article>)}</details></div>
    </div>
  </Modal>
}
