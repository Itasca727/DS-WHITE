import { ReviewMetaEditorV14 } from './MemoryToolsV14.js'
import { privateLibraryId,libraryName } from '../../services/memoryLibrary.js'
import { netGain } from '../../services/memoryV14.js'
import { setReviewMetaV14,setAllReviewLibraryV14,saveReviewOnlyV14 } from '../../services/chat/store.js'
import { useEffect,useMemo,useState } from 'react'
import { getVisibleMessages } from '../../services/chat/branches.js'
import { getContextRounds,getReplyText } from '../../services/chat/reply.js'
import { estimateTokens } from '../../services/chat/context.js'
import { validCompaction,validManualCompaction,withoutCompacted,compactionSourceMark } from '../../services/chat/compaction.js'
import { eligibleReviewRounds,resolveReviewRounds,reviewCounts,reviewMode,type ReviewGroup,type ReviewMode } from '../../services/chat/reviewCompaction.js'
import { applyReviewV131,chooseAllReviewV131,chooseReviewV131,decideReviewV131,discardReviewV131,editReviewV131,prepareReviewV131,protectReviewV131,splitReviewV131,restoreCompression,setCompactionPaused,setCompactionProfile,setCompactionRecallEnabled,setReviewModeV131,startReviewV131,stopReviewV131,useChatStore } from '../../services/chat/store.js'
import { useSettings,setAutoCompact } from '../../services/settings.js'
import { manualInter,editInter,interAvailable,useInterProgress,stopInter } from '../../services/chat/store.js'
import { useMemoryLibrary,memoryPreference,setMemoryPreference } from '../../services/memoryLibrary.js'
import type { Session } from '../../services/chat/types.js'
import styles from './ContextPanel.module.css'
import './WhiteV131.css'
const fmt=(n:number)=>Math.round(n).toLocaleString('en-US')
const duration=(ms:number)=>{const s=Math.max(0,Math.floor(ms/1000));return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`}
const range=(g:ReviewGroup)=>g.refs.length===1?`第 ${g.refs[0]?.index} 轮`:`第 ${g.refs[0]?.index}–${g.refs.at(-1)?.index} 轮`
const stateName:Record<ReviewGroup['state'],string>={queued:'待整理',running:'整理中',skipped:'保留原文',draft:'待审核',accepted:'已通过',kept:'保留原文',failed:'未完成',applied:'已归档'}
const groupSummary=(g:ReviewGroup)=>g.reason??stateName[g.state]
const modes:Record<ReviewMode,string>={manual:'人工审核',hybrid:'辅助审核',auto:'全自动'}
const Original=({rounds}:{rounds:ReturnType<typeof getContextRounds>})=><div className="w131-original">{rounds.map(([u,a])=><article key={u.id}><small>{new Date(u.createdAt).toLocaleString()}</small><b>你</b><div>{u.content}</div>{u.files.length>0&&<small>附件：{u.files.map(f=>f.name).join('、')}</small>}<b>回复</b><div>{getReplyText(a)}</div></article>)}</div>
export const CompressionReviewPanel=({session}:{session:Session})=>{
  const id=session.id,job=session.reviewJobV131
  const library=useMemoryLibrary(), own=privateLibraryId(id), targets=[{id:own,name:'本会话专属库'},...library.libraries.filter(g=>!g.id.startsWith('private:'))]
  const history=useMemo(()=>getVisibleMessages(session),[session]),rounds=useMemo(()=>getContextRounds(history),[history])
  const busy=useChatStore(s=>Boolean(s.streaming[id])),compacting=useChatStore(s=>Boolean(s.compacting[id])),progress=useChatStore(s=>s.reviewProgressV131[id])
  const pure=useMemoryLibrary(d=>memoryPreference(d,id).injection==='pure'),auto=useSettings(s=>s.autoCompact)
  const [target,setTarget]=useState('10'),[filter,setFilter]=useState('all'),[open,setOpen]=useState<string|null>(null),[tab,setTab]=useState('summary'),[edit,setEdit]=useState<string|null>(null),[notice,setNotice]=useState(''),[working,setWorking]=useState(false),[now,setNow]=useState(Date.now),[page,setPage]=useState(0)
  const disabled=busy||working||pure
  useEffect(()=>{if(!compacting)return;const t=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(t)},[compacting])
  useEffect(()=>{setPage(0);setOpen(null);setEdit(null)},[job?.id,filter])
  const counts=job?reviewCounts(job):undefined
  const activeAuto=validCompaction(session,history),activeManual=validManualCompaction(session,withoutCompacted(history,activeAuto))
  const saved=(activeAuto?.msgIds.length??0)+(activeManual?.msgIds.length??0)
  const run=async(fn:()=>Promise<unknown>)=>{setWorking(true);setNotice('');try{await fn()}catch(e){setNotice(e instanceof Error?e.message:'操作失败')}finally{setWorking(false)}}
  const restore=(action:Parameters<typeof restoreCompression>[1])=>{if(window.confirm('恢复对应原文？缓存可能重建。'))void run(()=>restoreCompression(id,action))}
  const start=()=>{if(window.confirm(job?.calls?'继续整理？本次最多12次 API，连续2批不合格暂停。':'先试压最多2次 API，确认收益后再继续？'))void run(()=>startReviewV131(id))}
  const reset=()=>{if(window.confirm('清除本次审核记录？已归档和原始聊天不变。'))void run(()=>discardReviewV131(id))}
  const groups=job?.groups.filter(g=>filter==='all'||(filter==='keep'?(['skipped','kept','failed','queued'].includes(g.state)||(g.state==='draft'&&!!g.issue)):filter==='draft'?['draft','accepted','failed'].includes(g.state):g.state==='applied'))??[]
  const stage=progress?.stage==='request'?'生成摘要':progress?.stage==='validation'?'校验':progress?.stage==='saving'?'保存':'准备中'
  const eta=progress&&progress.processed>=2?Math.max(0,(now-progress.runStarted)/progress.processed*(progress.runTotal-progress.processed)):undefined
  const editGroup=job?.groups.find(g=>g.id===open)
  const gain=job?.groups.filter(g=>g.state==='applied'&&g.draft).reduce((n,g)=>n+Math.max(0,netGain(g.before,estimateTokens(g.draft??''))),0)??0
  const bad=job?.groups.filter(g=>g.state==='draft'&&g.issue).reduce((n,g)=>n+g.refs.length,0)??0
  const pref=memoryPreference(library,id),inter=pref.strategy!=='pro'
  const recall=session.compactionRecallEnabled??!inter
  const ip=useInterProgress(state=>state[id])
  const [editor,setEditor]=useState<{index:number;text:string;source:NonNullable<Session['compaction']>}|null>(null)
  const available=useMemo(()=>interAvailable(session,history).length,[session,history])
  const planned=Math.min(rounds.length,Math.max(0,Number(target)||0))
  return <section className={styles.card+' w131-review'}>
    <div className="w131-head"><h3 className={styles.cardTitle}>历史整理</h3><span>{saved} 轮档案</span></div>
    <div className="w131-head"><label>自动整理</label><button type="button" role="switch" aria-checked={auto} aria-label="自动整理" disabled={busy} className={styles.switch+(auto?' '+styles.switchOn:'')} onClick={()=>{if(auto||window.confirm('开启所有会话的自动整理？接近容量时会调用 API。'))setAutoCompact(!auto)}}><span/></button></div>
    <div className="w131-head"><label htmlFor="strategy">压缩方式</label>
      <select id="strategy" disabled={busy} value={inter?'inter':'pro'} onChange={e=>setMemoryPreference(id,{strategy:e.target.value==='pro'?'pro':'inter'})}>
        <option value="inter">Inter 轻量压缩</option><option value="pro">Pro 高保真审核</option>
      </select>
    </div>
    <label><input type="checkbox" disabled={busy||pure} checked={!pure&&pref.readSummary!==false} onChange={e=>setMemoryPreference(id,{readSummary:e.target.checked})}/> 读取已有摘要（关闭后发送原文）</label>
    {inter&&<>
      <small>每批最多 10 轮，保留最近 4 轮。无事件可跳过，旧摘要不重写。自动触发后直接生效。可整理 {available} 轮。</small>
      <div className="w131-head"><input aria-label="Inter 轮数" style={{width:85}} type="number" min={10} max={available} value={target} onChange={e=>setTarget(e.target.value)}/>
      <button disabled={disabled} onClick={()=>setTarget(String(available))}>全部可选</button>
      <button disabled={disabled||pref.readSummary===false||available<10||!(Number(target)>=10&&Number(target)<=available)} onClick={()=>{if(window.confirm('调用 API 提取事件并应用，可能产生费用。继续？'))void run(()=>manualInter(id,Number(target)))}}>立即压缩</button></div>
      {ip&&<div role="status">{ip.detail}{ip.status==='running'&&<><progress value={ip.percent} max={100}/><button onClick={()=>stopInter(id)}>停止</button></>}</div>}
      {job&&<small>切换至 Pro 可查看已有审核任务。</small>}
    </>}
    {session.compaction?.blocks?.map((b,i)=>b.inter&&<details key={b.createdAt+':'+i}>
      <summary>Inter · {b.msgIds.length} 轮 · {b.text.length} 字符</summary>
      {editor?.index===i&&editor.source===session.compaction?<><textarea style={{width:'100%'}} rows={8} value={editor.text} onChange={e=>setEditor({...editor,text:e.target.value})}/>
      <button disabled={disabled} onClick={()=>void run(async()=>{await editInter(id,editor.source,i,editor.text);setEditor(null)})}>保存修改</button><button onClick={()=>setEditor(null)}>取消</button></>:<><div style={{whiteSpace:'pre-wrap'}}>{b.text||'本批无实质事件'}</div><button disabled={disabled||pref.readSummary===false||activeAuto!==session.compaction} onClick={()=>setEditor({index:i,text:b.text,source:session.compaction!})}>编辑摘要</button></>}
    </details>)}
    {!inter&&<div className="w131-head"><label htmlFor="w131-mode">自动审核</label><select id="w131-mode" value={reviewMode(session)} disabled={disabled} onChange={e=>{const mode=e.target.value as ReviewMode;if(mode==='manual'||window.confirm('自动通过合格档案？原文保留，可恢复；自动校验不保证语义完整。'))setReviewModeV131(id,mode)}}>{Object.entries(modes).map(([v,label])=><option key={v} value={v}>{label}</option>)}</select></div>}
    <div className="w131-head"><label>当前会话</label><button type="button" disabled={disabled} onClick={()=>setCompactionPaused(id,!session.compactionPaused)}>{session.compactionPaused?'恢复自动整理':'暂停自动整理'}</button></div>
    {!inter&&<><div className="w131-head"><label htmlFor="w131-profile">保真度</label><select id="w131-profile" value={session.compactionProfile??'detail'} disabled={disabled||!!job} onChange={e=>setCompactionProfile(id,e.target.value==='balanced'?'balanced':'detail')}><option value="detail">细节优先</option><option value="balanced">均衡节省</option></select></div>
    {!job?<><div className="w131-head"><span>最早轮次</span><div className={styles.stepper}><button type="button" onClick={()=>setTarget(String(Math.max(0,planned-1)))}>−</button><input aria-label="整理轮数" inputMode="numeric" value={target} onChange={e=>setTarget(e.target.value.replace(/\D/g,'').slice(0,6))}/><button type="button" onClick={()=>setTarget(String(Math.min(rounds.length,planned+1)))}>+</button></div><span>轮</span></div>
      <div className={styles.quick}>{[50,100,500,800,1000].map(n=><button key={n} type="button" className={planned===Math.min(n,rounds.length)?styles.quickOn:undefined} onClick={()=>setTarget(String(Math.min(n,rounds.length)))}>{n}</button>)}</div>
      <button className="w131-primary" type="button" disabled={disabled||planned===0} onClick={()=>void run(()=>prepareReviewV131(id,planned))}>预审 {fmt(planned)} 轮</button>
    </>:counts&&<>
      <div className="w131-head"><b>{compacting?'整理进度':!job.calls?'压缩预审':counts.queued+counts.running?'待继续':'整理结果'}</b><strong className="w131-accent">{counts.percent}%</strong></div>
      <progress aria-label="整理进度" max={Math.max(1,counts.total)} value={counts.done}/>
      <div className="w131-head w131-muted"><span>已处理 {counts.done}/{counts.total} 轮</span><span>{job.calls} 次 API</span></div>
      {compacting&&<div className="w131-live" role="status"><div>{stage??'准备中'} {progress?`${Math.min(progress.runTotal,progress.stage==='saving'?progress.processed:progress.processed+1)}/${progress.runTotal} 批`:'…'} · {fmt(progress?.chars??0)} 字</div><small>{progress?`本批 ${duration(now-progress.started)}`:'准备中'} · {eta===undefined?'剩余时间待估':`约剩 ${duration(eta)}`}</small></div>}
      <div className="w131-metrics"><div><small>待审核</small><strong>{counts.draft+counts.accepted-bad}</strong></div><div><small>已归档</small><strong>{counts.applied}</strong></div><div><small>保留原文</small><strong>{counts.kept+bad}</strong></div><div><small>未完成</small><strong>{counts.failed+counts.queued+counts.running}</strong></div></div>
      <div className="w131-head w131-muted"><span>不合格候选</span><b>{bad} 轮</b></div><div className="w131-head w131-muted"><span>已应用节省（估算）</span><b>{fmt(gain)} tokens</b></div>
      <div className="w131-actions">{compacting?<button type="button" onClick={()=>stopReviewV131(id)}>暂停</button>:<button type="button" className="w131-primary" disabled={disabled||!(counts.queued+counts.running)} onClick={start}>{job.calls?'继续整理':'生成候选'}</button>}<button type="button" disabled={disabled||!counts.accepted} onClick={()=>{if(window.confirm(`保存到各自所选记忆库，并应用已通过的 ${counts.accepted} 轮档案？`))void run(()=>applyReviewV131(id))}}>入库并应用 {counts.accepted} 轮</button><button type="button" disabled={disabled} onClick={reset}>新任务</button></div>
      {!job.calls&&<div className="w131-actions"><button type="button" disabled={disabled} onClick={()=>void run(()=>chooseAllReviewV131(id,true))}>全选可整理</button><button type="button" disabled={disabled} onClick={()=>void run(()=>chooseAllReviewV131(id,false))}>全部保留</button></div>}
      <div className="w131-head"><small>批量目标库</small><select disabled={disabled} value="" onChange={e=>{const target=e.target.value;if(target&&window.confirm('将未应用候选的目标库设为 '+libraryName(target,library)+'？'))void run(()=>setAllReviewLibraryV14(id,target))}}><option value="">选择</option>{targets.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></div>
      <div className="w131-tabs">{[['all','全部'],['draft','审核'],['keep','原文／未完成'],['applied','已归档']].map(([v,label])=><button type="button" key={v} aria-pressed={filter===v} onClick={()=>setFilter(v!)}>{label}</button>)}</div>
      {groups.slice(page*20,page*20+20).map(g=>{
        const expanded=open===g.id,source=expanded?resolveReviewRounds(g,history):undefined,canReview=expanded&&!!eligibleReviewRounds(g,session,history)
        const selectable=g.eligible&&['queued','skipped','kept'].includes(g.state)
        const first=rounds[g.refs[0]!.index-1],sample=first&&first[0].id===g.refs[0]!.userId?first[0].content.slice(0,48):''
        return <article className="w131-group" key={g.id}><div className="w131-head">{selectable&&<input type="checkbox" aria-label={`整理${range(g)}`} checked={g.state==='queued'} disabled={disabled} onChange={e=>void run(()=>chooseReviewV131(id,g.id,e.target.checked))}/>}<button type="button" className="w131-expand" onClick={()=>{setOpen(expanded?null:g.id);setTab(g.draft?'summary':'original');setEdit(null)}}><span>{range(g)} · {fmt(g.before)} t</span><small>{groupSummary(g)} {expanded?'⌃':'⌄'}</small>{!expanded&&sample&&<small className="w131-sample">{sample}</small>}</button></div>
          {expanded&&<div className="w131-body">{!source?<p className="w131-muted">原文版本已变化</p>:<><div className="w131-tabs">{[['summary','摘要'],['original','完整原文'],['compare','对照']].map(([v,l])=><button type="button" key={v} aria-pressed={tab===v} onClick={()=>setTab(v!)}>{l}</button>)}</div>{tab!=='summary'&&<Original rounds={source}/>}</>}
          {tab!=='original'&&<>{g.draft!==undefined?<><div className="w131-head"><small>摘要 {fmt(estimateTokens(g.draft))} t · 净节省 {g.before?Math.round(netGain(g.before,estimateTokens(g.draft))/g.before*100):0}%（估算）</small></div>{edit!==null&&editGroup?.id===g.id?<><textarea value={edit} onChange={e=>setEdit(e.target.value)} rows={10}/><div className="w131-actions"><button type="button" onClick={()=>setEdit(g.originalDraft??g.draft??'')}>AI 原稿</button><button type="button" disabled={disabled} onClick={()=>{const text=edit;void run(async()=>{await editReviewV131(id,g.id,text);setEdit(null)})}}>保存编辑</button><button type="button" onClick={()=>setEdit(null)}>取消</button></div></>:<><pre>{g.draft||'（空摘要）'}</pre>{canReview&&g.state!=='applied'&&<button type="button" disabled={disabled} onClick={()=>setEdit(g.draft??'')}>编辑摘要</button>}</>}{g.issue&&<small role="status">{g.issue}</small>}{canReview&&g.state!=='applied'&&<><div className="w131-head"><small>目标库</small><select disabled={disabled} value={g.libraryId??own} onChange={e=>{const target=e.target.value;if(target!==own&&!window.confirm('保存至 '+libraryName(target,library)+'？已加入该库的会话可能读取。'))return;void run(()=>setReviewMetaV14(id,g.id,g.meta??{importance:'B'},target))}}>{targets.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></div><details><summary>等级 {g.meta?.importance??'B'} · {g.meta?.title||'事件信息'}</summary><ReviewMetaEditorV14 key={g.id} meta={g.meta??{importance:'B'}} disabled={disabled} onSave={m=>void run(()=>setReviewMetaV14(id,g.id,m,g.libraryId??own))}/></details></>}</>:<small>尚无摘要</small>}</>}
          {canReview&&g.state!=='applied'&&<div className="w131-actions"><button type="button" disabled={disabled} onClick={()=>void run(()=>decideReviewV131(id,g.id,'kept'))}>保留原文</button><button type="button" disabled={disabled} onClick={()=>{if(window.confirm('永久保护这批原文？可在发送范围解除。'))void run(()=>protectReviewV131(id,g.id))}}>保护原文</button>{g.refs.length>1&&<button type="button" disabled={disabled} onClick={()=>{if(window.confirm('拆成两批？本批候选摘要将被替换，原文不变。'))void run(async()=>{await splitReviewV131(id,g.id);setOpen(null);setEdit(null)})}}>拆批</button>}{g.draft!==undefined&&['draft','accepted','kept'].includes(g.state)&&<button type="button" disabled={disabled||!!g.issue||!!g.interrupted||edit!==null} onClick={()=>void run(()=>decideReviewV131(id,g.id,'accepted'))}>通过审核</button>}{g.draft?.trim()&&!g.interrupted&&<button type="button" disabled={disabled||edit!==null} onClick={()=>{if(window.confirm('仅保存此候选为记忆，原文仍参与聊天？'))void run(()=>saveReviewOnlyV14(id,g.id))}}>仅入库</button>}{['draft','failed','kept','accepted'].includes(g.state)&&<button type="button" disabled={disabled} onClick={()=>{if(window.confirm('重新排队整理？开始后额外计费。'))void run(()=>decideReviewV131(id,g.id,'queued'))}}>重新整理</button>}</div>}
          </div>}</article>
      })}
      {groups.length>20&&<div className="w131-actions"><button type="button" disabled={page===0} onClick={()=>setPage(p=>p-1)}>上一页</button><span>{page+1}/{Math.ceil(groups.length/20)}</span><button type="button" disabled={(page+1)*20>=groups.length} onClick={()=>setPage(p=>p+1)}>下一页</button></div>}
      {groups.length===0&&<small>暂无记录</small>}
    </>}
    </>}
    <div className="w131-head"><label>原文召回{session.compactionRecallEnabled===undefined?'（默认只回查 Pro）':''}</label><button type="button" role="switch" aria-label="原文召回" aria-checked={recall} className={styles.switch+(recall?' '+styles.switchOn:'')} disabled={busy} onClick={()=>setCompactionRecallEnabled(id,!recall)}><span/></button></div>
    <details className="w131-library"><summary>已归档 · {saved} 轮</summary>{(['auto','manual'] as const).flatMap(kind=>{const c=kind==='auto'?session.compaction:session.manualCompaction,active=kind==='auto'?activeAuto:activeManual;return (c?.blocks??[]).map((b,i)=>{const rs=rounds.filter(r=>{const k=b.msgIds.indexOf(r[0].id);return k>=0&&b.replyIds?.[k]===r[1].id&&b.sourceMarks?.[k]===compactionSourceMark(r)});return <details className="w131-group" key={`${kind}-${i}`}><summary>{kind==='auto'?'自动':'手动'} {i+1} · {b.msgIds.length} 轮 · {active?.blocks?.includes(b)?'有效':'失效'}</summary><pre>{b.text}</pre><details><summary>完整原文</summary><Original rounds={rs}/></details><button disabled={busy||working} type="button" onClick={()=>restore({kind:'block',source:kind,index:i})}>恢复原文</button></details>})})}</details>
    <details className="w131-library"><summary>回退记录 · {session.compactionVersions?.length??0}</summary><div className="w131-actions"><button type="button" disabled={busy||working||!session.compactionVersions?.length} onClick={()=>restore({kind:'version',index:session.compactionVersions!.length-1})}>回退上次</button><button type="button" disabled={busy||working||!(session.compaction||session.manualCompaction||session.safeManualRequested||job)} onClick={()=>restore({kind:'all'})}>恢复全部原文</button><button type="button" disabled={busy||working||!(session.manualCompaction||session.safeManualRequested||session.contextCompress)} onClick={()=>restore({kind:'manual'})}>仅恢复手动</button></div>{(session.compactionVersions??[]).map((v,i)=><div className="w131-head" key={i}><small>{new Date(v.createdAt).toLocaleString()} · {v.label}</small><button type="button" disabled={busy||working} onClick={()=>restore({kind:'version',index:i})}>恢复</button></div>)}</details>
    {pure&&<small>纯净模式 · 不整理</small>}{notice&&<div role="alert" className="w131-live">{notice}</div>}
  </section>
}
