import { useRef, useState } from 'react'
import { useSettings } from '../../services/settings.js'
import { useChatStore } from '../../services/chat/store.js'
import { memorySummaryRounds } from '../../services/chat/memorySummary.js'
import { setSharedLibrary, setAllMemoryEntries, deleteMemoryLibrary, activeMemoryLibraries, BACKGROUND_LIBRARY, moveMemoryToBackground, memoryPreference, setMemoryPreference, pinMemory, setAnchorPersona, type InjectionMode, type RetrievalMode, createMemoryLibrary, deleteMemoryEntry, exportMemoryLibrary, importMemoryLibrary, libraryName, privateLibraryId, renameMemoryLibrary, registerMemoryLibrary, MAX_ENTRY_CHARS, MAX_MEMORY_CHARS, saveMemoryEntry, setLibraryEnabled, toggleMemoryEntry, TIER_NAMES, useMemoryLibrary, type MemoryEntry, type MemoryTier } from '../../services/memoryLibrary.js'
import { acceptMemoryDraft, cancelMemoryJob, configureAuto, defaultAuto, discardMemoryJob, removeMemoryDraft, resumeMemoryJob, setSummaryPrompt, startMemoryJob, updateMemoryDraft, useMemoryTasks } from '../../services/chat/memoryTasks.js'
import { saveFile } from '../../utils/saveFile.js'
import { Modal } from '../base/Modal.js'
import styles from './MemoryLibraryDialog.module.css'

export const MemoryLibraryDialog = ({ onClose }: { onClose: () => void }) => {
  const library = useMemoryLibrary()
  const session = useChatStore(state => state.activeId ? state.sessionCache[state.activeId] : undefined)
  const [managedId, setManagedId] = useState<string>()
  const ownId = session ? privateLibraryId(session.id) : undefined
  const groupId = managedId && (!session || !managedId.startsWith('private:') || managedId===ownId) ? managedId : ownId ?? BACKGROUND_LIBRARY
  const activeIds = activeMemoryLibraries(library,session?.id)
  const groupActive = !!session && activeIds.includes(groupId)
  const entries = library.entries.filter(e => e.libraryId === groupId).sort((a,b)=>['core','important','archive','persona'].indexOf(a.tier)-['core','important','archive','persona'].indexOf(b.tier))
  const preference=session?memoryPreference(library,session.id):undefined
  const streaming=useChatStore(state=>session?!!state.streaming[session.id]:false)
  const tasks = useMemoryTasks()
  const groups = library.libraries.filter(g=>!session||!g.id.startsWith('private:')||g.id===ownId)
  for (const item of [...tasks.drafts,...Object.values(tasks.jobs)]) { const id=item.libraryId ?? privateLibraryId(item.sessionId); if((!session||!id.startsWith('private:')||id===ownId)&&!groups.some(g=>g.id===id))groups.push({id,name:libraryName(id,library)+' · 待审核'}) }
  if (session && !groups.some(g => g.id === privateLibraryId(session.id))) groups.push({ id: privateLibraryId(session.id), name: '本会话独立记忆库' })
  const [groupName, setGroupName] = useState('')
  const [tier, setTier] = useState<MemoryTier>('important')
  const [draftTiers, setDraftTiers] = useState<Record<string, MemoryTier>>({})
  const [draft, setDraft] = useState('')
  const [source, setSource] = useState<MemoryEntry['source']>('manual')
  const [editing, setEditing] = useState<string>()
  const [range, setRange] = useState('30')
  const [from, setFrom] = useState(1)
  const [to, setTo] = useState(30)
  const job = session ? tasks.jobs[session.id] : undefined
  const busy = session ? !!tasks.running[session.id] : false
  const auto = session ? tasks.auto[session.id] ?? defaultAuto() : defaultAuto()
  const [interval, setInterval] = useState('')
  const [notice, setNotice] = useState('')
  const [search, setSearch] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  const run = (action: () => void) => {
    try { action() } catch (error) { setNotice(error instanceof Error ? error.message : '操作失败') }
  }
  const reset = () => { setDraft(''); setEditing(undefined); setSource('manual'); setTier('important') }
  const close = () => {
    if (draft.trim() && !window.confirm('关闭会丢弃尚未保存的手动编辑内容，确定吗？')) return
    onClose()
  }
  const runAsync = (action: () => Promise<void>) => {
    setNotice('')
    void action().catch(error => setNotice(error instanceof Error ? error.message : '总结失败'))
  }
  const summarize = () => {
    if (!session || busy || job || !groupActive) return
    const n = memorySummaryRounds(session).length
    const start = range === 'custom' ? from : range === 'all' ? 1 : Math.max(1, n - Number(range) + 1)
    const end = range === 'custom' ? to : n
    if (!window.confirm(`总结第 ${start}～${end} 个可总结轮次到「${libraryName(groupId,library)}」？会分批调用 DeepSeek API 并计费，结果进入待审核区。${groupId!==ownId?'该库可被其他加入的会话读取，请确认适合共享。':''}`)) return
    runAsync(() => startMemoryJob(session, start, end, useSettings.getState().apiKey ?? '',groupId))
  }
  const used = entries.filter(item => item.enabled && (item.tier === 'core' || item.tier === 'important')).reduce((sum, item) => sum + item.text.length, 0)
  const visibleDrafts = tasks.drafts.filter(d => (d.libraryId ?? privateLibraryId(d.sessionId)) === groupId)
  const chooseGroup = (id: string) => { if (draft.trim() && !window.confirm('切换记忆库会放弃尚未保存的编辑内容，确定吗？')) return; run(() => { registerMemoryLibrary(id); setManagedId(id); reset() }) }
  const available = session ? memorySummaryRounds(session).length : 0
  return <Modal title="长期记忆库" closable motion="sheet" onClose={close} className={styles.dialog} mainClassName={styles.main}>
    <div className={styles.root}>
      {notice && <div className={styles.notice} role="status" aria-live="polite">{notice}</div>}
      <div className={styles.section}>
        <label className={styles.switch}><input type="checkbox" checked={library.enabled} onChange={event => run(() => { setLibraryEnabled(event.target.checked); setNotice('设置已保存') })}/> <strong>聊天时使用记忆库（总开关）</strong></label>
        <p>关闭时不会附加本记忆库内容。开启后同时读取本会话专属库、已加入的公共背景库及可选共享分组：核心与重要记忆始终可用（默认追加式复用已有历史快照）；历史档案与人格原文结合当前问题和最近4轮本地检索，档案最多5条、人格原文最多2条，共6000字符，追加到本轮消息末尾并原样回传历史快照，避免检索变化破坏缓存。停用、编辑、删除或切库会撤回旧档案。原有压缩设置独立生效。</p>
        <small>{entries.length} 条 · 固定记忆已启用 {used.toLocaleString()} / {MAX_MEMORY_CHARS.toLocaleString()} 字符 · 本机保存</small>
      </div>
      {session&&preference&&<div className={styles.section}>
        <strong>V9 · 人格连续性与检索</strong>
        <label>记忆注入方式 <select disabled={streaming} value={preference.injection} onChange={e=>{const injection=e.target.value as InjectionMode;if(window.confirm('切换注入方式可能重建缓存；纯净模式可能超过模型窗口。确定切换？'))run(()=>setMemoryPreference(session.id,{injection}))}}>
          <option value="standard">标准记忆（缓存优化）</option><option value="natural">自然人格（官方 system 原文）</option><option value="pure">官方纯净（无记忆、无压缩）</option></select></label>
        <small>追加式策略下固定记忆随首次发送的历史快照保留；V8 兼容策略下自然模式将固定资料放在首个可用用户消息。纯净模式临时绕过记忆和压缩，不删除已有数据。切换模式可能重建缓存。</small>
        <label>检索方式 <select disabled={streaming||preference.injection==='pure'} value={preference.retrieval} onChange={e=>{const retrieval=e.target.value as RetrievalMode;if(retrieval==='smart'&&!window.confirm('每轮最多额外调用2次 DeepSeek 官方 API 进行候选筛选，可能产生费用及延迟；会发送候选记忆与近期语境。确定？'))return;run(()=>setMemoryPreference(session.id,{retrieval}))}}><option value="local">本地多轮＋概念＋标签（免费）</option><option value="smart">官方 DeepSeek AI 语义筛选（额外计费）</option><option value="all">预算内尽量全量</option></select></label>
        <small>本地是词法及有限内置概念匹配，不是神经网络向量模型；添加相同的 #人物名 或 #事件名 标签（用空格分隔）可以建立关联。AI 筛选不修改主聊天请求前缀，失败回退本地。</small>
        <label>固定记忆缓存策略 <select disabled={streaming} value={preference.cachePolicy??'append'} onChange={e=>run(()=>{if(window.confirm('切换策略可能一次性重建缓存，确定？'))setMemoryPreference(session.id,{cachePolicy:e.target.value as 'append'|'legacy'})})}><option value="append">追加式（推荐，新增固定记忆不改开头）</option><option value="legacy">V8 固定前缀（兼容模式）</option></select></label>
        <small>追加式将已确认固定记忆保留在其首次发送的历史消息中，新条目追加至末尾。压缩或排除该轮后会重新提供仍启用的固定记忆；删除、停用或修改旧条目仍可能重建缓存。</small>
        <label className={styles.switch}><input type="checkbox" disabled={streaming} checked={preference.reuseArchive!==false} onChange={e=>run(()=>setMemoryPreference(session.id,{reuseArchive:e.target.checked}))}/> 缓存优先：复用历史中已发送的相同记忆，不重复追加</label>
        <label className={styles.switch}><input type="checkbox" disabled={streaming} checked={preference.privateMode===true} onChange={e=>run(()=>{if(window.confirm('改变工具设置可能重建缓存；隐私模式关闭联网搜索及读取链接。'))setMemoryPreference(session.id,{privateMode:e.target.checked})})}/> 隐私聊天（禁用网页阅读和搜索）</label>
        <small>回复下方可查看本轮实际组装的记忆。人格原文可从回复或收藏夹保存；也可手动添加真实问答，不自动生成角色命令。</small>
      </div>}
      <div className={styles.section}>
        <strong>V9 · 公共背景与会话专属记忆</strong>
        {session&&preference&&<>
          <label className={styles.switch}><input type="checkbox" disabled={streaming} checked={preference.background===true} onChange={e=>{const background=e.target.checked;if(window.confirm(background?'加入后，本会话将同时读取公共背景库及自己的专属记忆。固定前缀可能重建缓存。确定？':'退出后不再发送公共背景库条目及旧注入快照；历史回复原文不删除，可能仍含相关内容。确定？'))run(()=>setMemoryPreference(session.id,{background}))}}/> 加入公共背景记忆库</label>
          <small>本会话专属记忆始终保留，与背景库叠加读取（总开关关闭或纯净模式除外）。加入背景库的其他会话不会读取本会话专属库。</small>
          <strong>同时使用多个共享记忆库（可多选）</strong>
          {groups.filter(g=>g.id!==BACKGROUND_LIBRARY&&!g.id.startsWith('private:')&&library.libraries.some(l=>l.id===g.id)).map(g=><label key={g.id} className={styles.switch}><input type="checkbox" disabled={streaming} checked={activeIds.includes(g.id)} onChange={e=>run(()=>{if(window.confirm('更改读取范围可能重建缓存，确定？'))setSharedLibrary(session.id,g.id,e.target.checked)})}/> {g.name}</label>)}
          <small>可同时勾选任意多个共享分组；本会话专属库始终独立，其他会话的专属库不允许勾选。</small>
          {library.bindings[session.id]?.startsWith('private:')&&library.bindings[session.id]!==ownId&&<p>检测到旧版绑定其他会话的专属库，V8 不再读取该库，原数据保留。若确需共享，请在原会话中明确移入公共背景库或手动复制到共享分组。</p>}
          <small>当前读取范围：{activeIds.map(id=>id===ownId?'本会话专属':libraryName(id,library)).join(' + ')}。纯净模式或总开关关闭时不注入。</small>
        </>}
        <label>当前编辑的记忆库（切换仅影响管理，不改变读取范围）<select aria-label="选择记忆库" disabled={streaming} value={groupId} onChange={e => chooseGroup(e.target.value)}>{groups.map(g => <option key={g.id} value={g.id}>{g.id===ownId?'本会话专属记忆库':g.name}</option>)}</select></label>
        <small>公共背景适合个人经历、身份和长期偏好，选择「重要记忆」即可每轮固定携带；加入背景库的会话数：{Object.values(library.preferences??{}).filter(p=>p.background).length}。专属库适合本窗口的独有设定、关系和约定。新自动整理、从回复保存的人格原文默认归本会话专属库；手动总结可明确选择已加入的共享库。旧任务仍归原目标库。</small>
        <input aria-label="记忆库名称" type="text" maxLength={100} placeholder="输入新共享库名称或重命名" value={groupName} onChange={e => setGroupName(e.target.value)}/>
        <div className={styles.actions}><button disabled={!groupName.trim()||streaming} onClick={() => { if (draft.trim() && !window.confirm('新建库会放弃未保存编辑，确定吗？')) return; run(() => { const id = createMemoryLibrary(groupName); setManagedId(id); reset(); setGroupName('') }) }}>新建共享分组</button><button disabled={!groupName.trim()||groupId===BACKGROUND_LIBRARY||streaming} onClick={() => run(() => { renameMemoryLibrary(groupId, groupName); setGroupName('') })}>重命名编辑库</button>{session && <button disabled={streaming} onClick={() => chooseGroup(privateLibraryId(session.id))}>编辑本会话专属库</button>}<button disabled={streaming} onClick={()=>chooseGroup(BACKGROUND_LIBRARY)}>编辑公共背景库</button></div>
        <small>当前编辑：{groupId===ownId?'本会话专属记忆库':libraryName(groupId,library)} · {groupActive?'已加入当前会话':'仅管理，当前会话不读取'}</small>
      </div>
      <div className={styles.section}>
        <strong>{editing ? '编辑记忆' : '添加记忆'}</strong>
        <div className={styles.actions}>
          <button type="button" disabled={busy} onClick={() => { if (!draft.trim() || window.confirm('放弃当前未保存草稿？')) reset() }}>手动添加</button>
          <select aria-label="AI 总结范围" value={range} disabled={busy || !!job} onChange={event => setRange(event.target.value)}>
            {[10, 30, 50, 100].map(n => <option key={n} value={String(n)}>最近 {n} 轮</option>)}
            <option value="all">全部历史</option><option value="custom">自定义范围</option>
          </select>
          <button type="button" disabled={busy || !!job || !available || !groupActive} onClick={summarize}>AI 分批总结</button>
        </div>
        {range === 'custom' && <div className={styles.actions}><label>第 <input type="number" min={1} max={available} value={from} disabled={busy || !!job} onChange={e => setFrom(Number(e.target.value))}/> 轮</label><label>至 <input type="number" min={1} max={available} value={to} disabled={busy || !!job} onChange={e => setTo(Number(e.target.value))}/> 轮</label></div>}
        <p>{session ? `当前分支有 ${available} 个可总结轮次（不含排除轮次、未完成回复或附件原件）；范围按这些轮次从 1 开始编号。` : '打开一段聊天后即可使用 AI 总结。'} 分批调用官方 API 会计费；每批结果独立保存为待审核草稿，不会自动注入聊天。</p>
        {job && <div className={styles.entry}>
          <strong>{job.kind === 'auto' ? '自动整理' : '手动总结'} · {busy ? '进行中' : '已暂停 / 待继续'}</strong>
          <progress value={job.done} max={job.done + job.queue.length}/><small>已完成 {job.done} / {job.done + job.queue.length} 批（遇到超长会自动增加批次）</small>
          {job.error && <p role="alert">{job.error}</p>}
          <div className={styles.actions}>
            {busy ? <button onClick={() => cancelMemoryJob(job.sessionId)}>暂停</button> : <><button onClick={() => runAsync(() => resumeMemoryJob(job.sessionId, useSettings.getState().apiKey ?? ''))}>继续未完成批次</button><button onClick={() => { if (window.confirm('放弃剩余批次？已生成的草稿会保留。')) run(() => discardMemoryJob(job.sessionId)) }}>放弃剩余批次</button></>}
          </div>
        </div>}
        <label>记忆层级 <select value={tier} onChange={e => setTier(e.target.value as MemoryTier)}>{Object.entries(TIER_NAMES).map(([id,name]) => <option key={id} value={id}>{name}</option>)}</select></label>
        <small>核心人设由人工编辑；重要记忆固定携带；历史档案及人格原文按需召回。人格原文请填写真实对话；不要改写为角色命令。</small>
        <textarea aria-label="记忆内容" placeholder="写下你希望 AI 记住的人设、偏好、约定或重要经历…" value={draft} disabled={busy} onChange={event => setDraft(event.target.value)} rows={6}/>
        <small>{source === 'ai' ? 'AI 草稿' : '手动记忆'} · {draft.length} / {MAX_ENTRY_CHARS} 字符</small>
        <div className={styles.actions}>
          <button className={styles.primary} disabled={busy || !draft.trim() || draft.length > MAX_ENTRY_CHARS} onClick={() => run(() => { if(!groupId.startsWith('private:')&&!window.confirm('保存到可共享的记忆库？所有已加入该库的会话都可能读取此内容。'))return; saveMemoryEntry(draft, source, editing, groupId, tier); reset(); setNotice('记忆已保存') })}>保存记忆</button>
          <button disabled={busy} onClick={reset}>清空草稿</button>
        </div>
      </div>
      <div className={styles.section}>
        <strong>自动整理（当前聊天）</strong>
        <label className={styles.switch}><input type="checkbox" disabled={!session} checked={auto.enabled} onChange={e => { if (!session) return; const enabled = e.target.checked; if (enabled && !window.confirm('开启后每达到设定轮数将额外调用 API 并计费，结果仅进入待审核区，是否开启？')) return; run(() => configureAuto(session, enabled, Number(interval || auto.every))) }}/> 每隔指定轮数自动整理</label>
        <div className={styles.actions}><label>每 <input type="number" min={1} max={1000} value={interval || auto.every} disabled={!session} onChange={e => setInterval(e.target.value)}/> 轮</label><button disabled={!session} onClick={() => { if (session) run(() => { configureAuto(session, auto.enabled, Number(interval || auto.every)); setInterval(''); setNotice('自动整理间隔已保存') }) }}>保存间隔</button></div>
        <small>新自动整理只进入本会话专属库的待审核区。已积累 {auto.pending.length} / {auto.every} 个新轮次。默认关闭；从开启之后开始计算。同一提问重生成不重复计数。任务仅在网页运行且连接正常时进行，关闭网页后可手动继续；失败不自动反复扣费。</small>
        <label>自定义总结偏好（不改变普通聊天提示词）<textarea key={tasks.prompt} defaultValue={tasks.prompt} maxLength={2000} rows={4} onBlur={e => run(() => setSummaryPrompt(e.target.value))}/></label>
        <small>修改后点击输入框外自动保存，下一次新建总结任务生效。</small>
      </div>
      <div className={styles.section}>
        <strong>待审核的 AI 记忆草稿 · {visibleDrafts.length} 条</strong>
        <p>此处只显示属于当前库的草稿。可以编辑、逐条保存为启用或停用的记忆；未经确认不会进入聊天请求。共享库草稿启用后，其他已加入的会话也可以读取。</p>
        {visibleDrafts.map(item => <article key={item.id} className={styles.entry}>
          <small>{item.kind === 'auto' ? '自动整理' : '手动总结'} · 第 {item.batch} 批 · {new Date(item.createdAt).toLocaleString()} · {item.sessionId === session?.id ? '当前聊天' : '其他聊天'}</small>
          <textarea aria-label="待审核记忆" value={item.text} maxLength={MAX_ENTRY_CHARS} onChange={e => run(() => updateMemoryDraft(item.id, e.target.value))} rows={5}/>
          <label>保存层级 <select value={draftTiers[item.id] ?? 'archive'} onChange={e => setDraftTiers(old => ({...old,[item.id]:e.target.value as MemoryTier}))}><option value="archive">历史档案</option><option value="important">重要记忆</option><option value="core">核心人设（人工确认）</option></select></label>
          <div className={styles.actions}>
            <button disabled={!item.text.trim()} onClick={() => run(() => { if(!groupId.startsWith('private:')&&!window.confirm('启用共享记忆？已加入该库的其他会话也可以读取。'))return; acceptMemoryDraft(item.id, true, draftTiers[item.id] ?? 'archive'); setNotice('已保存为启用记忆') })}>保存并启用</button>
            <button disabled={!item.text.trim()} onClick={() => run(() => { acceptMemoryDraft(item.id, false, draftTiers[item.id] ?? 'archive'); setNotice('已保存为停用记忆') })}>保存为停用</button>
            <button onClick={() => { if (window.confirm('丢弃这条草稿？')) run(() => removeMemoryDraft(item.id)) }}>丢弃</button>
          </div>
        </article>)}
      </div>
      <div className={styles.section}>
        <strong>已保存的记忆</strong>
        <div className={styles.actions}><button disabled={streaming||busy||!entries.some(e=>!e.enabled)} onClick={()=>run(()=>{if(window.confirm('启用当前编辑库全部记忆？可能增加输入费用；固定记忆超过预算则整次操作取消。')){try{setAllMemoryEntries(groupId,true);setNotice('本库全部记忆已启用')}catch(error){if(error instanceof Error&&error.message.includes('24000')&&window.confirm('固定记忆超过每库24000字符。是否将超额的重要记忆转为按需检索历史档案，再启用全部？核心人设不会降级。')){const n=setAllMemoryEntries(groupId,true,true);setNotice(`本库全部启用；${n}条重要记忆转为档案`)}else throw error}}})}>一键启用全部</button><button disabled={streaming||busy||!entries.some(e=>e.enabled)} onClick={()=>run(()=>{if(window.confirm('停用本库全部记忆？'))setAllMemoryEntries(groupId,false)})}>一键停用全部</button>
        <button disabled={Object.values(tasks.running).some(Boolean)||Object.values(tasks.jobs).some(j=>j.libraryId===groupId)||tasks.drafts.some(d=>d.libraryId===groupId)||streaming} onClick={()=>run(()=>{if(window.confirm(`删除/清空「${libraryName(groupId,library)}」的全部 ${entries.length} 条记忆并解除所有共享绑定？不可撤销，请先备份。已有聊天原文与历史回复内的快照不会删除。`)){deleteMemoryLibrary(groupId);setManagedId(ownId??BACKGROUND_LIBRARY);reset();setNotice('记忆库已删除或清空')}})}>{groupId===BACKGROUND_LIBRARY||groupId==='legacy'||groupId.startsWith('private:')?'清空此记忆库':'删除此记忆库'}</button></div>
        <small>有未完成任务或待审核草稿的库，请先处理后删除。内置库清空后可重新使用。</small>
        <input type="search" placeholder="搜索记忆" aria-label="搜索记忆" value={search} onChange={event => setSearch(event.target.value)}/>
        {!entries.length && <p>还没有记忆。手动添加，或者让 AI 总结一段对话。</p>}
        {entries.filter(item => item.text.toLowerCase().includes(search.toLowerCase())).map(item => <article className={styles.entry} key={item.id}>
          <div className={styles.actions}><label className={styles.switch}><input type="checkbox" checked={item.enabled} onChange={event => run(() => toggleMemoryEntry(item.id, event.target.checked))}/> {item.enabled ? '启用' : '停用'}</label><small>{TIER_NAMES[item.tier]} · {item.source === 'ai' ? 'AI 总结' : '手动'} · {new Date(item.updatedAt).toLocaleDateString()}</small></div>
          <div className={styles.memoryText}>{item.text}</div>
          {groupActive&&session&&preference&&item.tier==='persona'&&<label className={styles.switch}><input type="checkbox" disabled={streaming||!item.enabled||preference.injection==='pure'} checked={preference.anchorPersona?.includes(item.id)??false} onChange={e=>run(()=>{if(window.confirm('修改固定人格原文会改变稳定前缀，可能重建缓存。确定？'))setAnchorPersona(session.id,item.id,e.target.checked)})}/> 固定参考原文（最多2条，独立于 system，不随每轮检索变化）</label>}
          {groupActive&&session&&preference&&(item.tier==='archive'||item.tier==='persona')&&<label className={styles.switch}><input type="checkbox" disabled={streaming||!item.enabled||preference.injection==='pure'||preference.anchorPersona?.includes(item.id)} checked={preference.pinned?.includes(item.id)??false} onChange={e=>run(()=>pinMemory(session.id,item.id,e.target.checked))}/> 下一轮优先携带（预算允许；成功发送后取消指定）</label>}
          <div className={styles.actions}>
            <button disabled={busy} onClick={() => { if (draft.trim() && !window.confirm('放弃当前未保存草稿？')) return; setEditing(item.id); setDraft(item.text); setSource(item.source); setTier(item.tier) }}>编辑</button>
            {groupId!==BACKGROUND_LIBRARY&&<button disabled={busy||streaming} onClick={()=>{if(window.confirm('移入公共背景库？所有已加入背景库的会话都可能看到它；原库将不再单独保存该条。'))run(()=>{moveMemoryToBackground(item.id);if(editing===item.id)reset();setNotice('已移入公共背景库')})}}>移入公共背景库</button>}
            <button disabled={busy} onClick={() => { if (window.confirm('确定删除这条记忆？')) run(() => { deleteMemoryEntry(item.id); if (editing === item.id) reset(); setNotice('已删除') }) }}>删除</button>
          </div>
        </article>)}
      </div>
      <div className={styles.section}>
        <strong>备份与迁移</strong>
        <p>所有分组记忆单独导出为 JSON，不包含 API Key；导入合并条目（默认停用），不会自动绑定会话或加入公共背景库。原版聊天 ZIP 不包含本记忆库；待审核草稿、任务断点和自动整理配置也不在记忆库导出内。换网址或设备需要手动导入。</p>
        <div className={styles.actions}>
          <button onClick={() => { void saveFile(new File([exportMemoryLibrary()], 'white-memory-library.json', { type: 'application/json' })).catch(() => setNotice('导出失败')) }}>导出记忆库</button>
          <button onClick={() => fileInput.current?.click()}>导入记忆库</button>
          <input ref={fileInput} type="file" accept=".json,application/json" hidden onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (!file) return; if (file.size > 8_000_000) { setNotice('文件太大'); return } void file.text().then(raw => run(() => { const n = importMemoryLibrary(raw); setNotice(`已合并 ${n} 条新记忆（默认停用）`) })).catch(() => setNotice('读取失败')) }}/>
        </div>
      </div>
    </div>
  </Modal>
}
