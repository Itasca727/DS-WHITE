import './WhiteV14.css'
import { copyToBackground,inspectMemoryImport,importMemoryCopies,memoryLoadError } from '../../services/memoryLibrary.js'
import { flushVault } from '../../services/privacyVault.js'
import { MetaFieldsV14,MemoryToolsV14 } from './MemoryToolsV14.js'
import { levels,type MemoryMeta } from '../../services/memoryV14.js'
import { useRef, useState } from 'react'
import { useSettings } from '../../services/settings.js'
import { useChatStore } from '../../services/chat/store.js'
import { memorySummaryRounds } from '../../services/chat/memorySummary.js'
import { setSharedLibrary, setAllMemoryEntries, deleteMemoryLibrary, activeMemoryLibraries, BACKGROUND_LIBRARY, memoryPreference, setMemoryPreference, pinMemory, setAnchorPersona, type InjectionMode, type RetrievalMode, createMemoryLibrary, deleteMemoryEntry, exportMemoryLibrary, libraryName, privateLibraryId, renameMemoryLibrary, registerMemoryLibrary, MAX_ENTRY_CHARS, MAX_MEMORY_CHARS, saveMemoryEntry, setLibraryEnabled, toggleMemoryEntry, TIER_NAMES, useMemoryLibrary, type MemoryEntry, type MemoryTier } from '../../services/memoryLibrary.js'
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
  const [levelFilter,setLevelFilter]=useState('all'),[inlineMeta,setInlineMeta]=useState<MemoryMeta>({importance:'B'})
  const [importing,setImporting]=useState(false)
  const [search, setSearch] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  const run = (action: () => void) => {
    try { action() } catch (error) {const msg=error instanceof Error?error.message:'操作失败';setNotice(msg);window.alert(msg)}
  }
  const reset = () => { setDraft(''); setEditing(undefined); setSource('manual'); setTier('important') }
  const close = () => {
    if (draft.trim() && !window.confirm('关闭会丢弃尚未保存的手动编辑内容，确定吗？')) return
    onClose()
  }
  const runAsync = (action: () => Promise<void>) => {
    setNotice('')
    void action().catch(error => {const msg=error instanceof Error?error.message:'操作失败';setNotice(msg);window.alert(msg)})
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
  const ioError=(prefix:string,error:unknown)=>{const msg=prefix+'：'+(error instanceof Error?error.message:String(error));setNotice(msg);window.alert(msg)}
  const exportV14=async(id?:string)=>{try{const ok=await saveFile(new File([exportMemoryLibrary(id)],`white-memory-${id?'library':'all'}-${Date.now()}.json`,{type:'application/json'}));setNotice(ok?'已交给系统保存':'已取消导出')}catch(e){ioError('导出失败',e)}}
  const importV14=async(file:File)=>{if(draft.trim()&&!window.confirm('导入后切换记忆库，放弃当前未保存编辑？'))return;setImporting(true);try{if(file.size>8_000_000)throw Error('文件超过 8 MB');const raw=await file.text(),parsed=inspectMemoryImport(raw);if(!window.confirm(`导入 ${parsed.entries.length} 条记忆？保留重复内容，建立独立导入库，默认停用、不自动绑定。`))return;const result=importMemoryCopies(raw);await flushVault();setManagedId(result.libraries[0]?.id);reset();const msg=`导入成功：${result.count} 条 · ${result.libraries.length} 个库`;setNotice(msg);window.alert(msg)}catch(e){ioError('导入失败',e)}finally{setImporting(false)}}
  return <Modal title="长期记忆库" closable motion="sheet" onClose={close} className={styles.dialog} mainClassName={styles.main}>
    <div className={styles.root}>
      <div className={styles.section+' w14-library-top'}>
        <label>记忆库 <select aria-label="当前记忆库" disabled={streaming||importing} value={groupId} onChange={e=>chooseGroup(e.target.value)}>{groups.map(g=><option key={g.id} value={g.id}>{g.id===ownId?'本会话专属库':g.name}</option>)}</select></label>
        <div className="w14-metrics"><div><small>记忆</small><b>{entries.length}</b></div><div><small>启用</small><b>{entries.filter(e=>e.enabled).length}</b></div><div><small>固定字符</small><b>{used.toLocaleString()}/{MAX_MEMORY_CHARS.toLocaleString()}</b></div></div>
        <div className={styles.actions}><button disabled={importing||streaming} onClick={()=>fileInput.current?.click()}>导入</button><button disabled={importing} onClick={()=>void exportV14(groupId)}>导出本库</button><button disabled={importing} onClick={()=>void exportV14()}>全部导出</button></div>
        <input ref={fileInput} type="file" accept=".json,application/json" hidden onChange={event=>{const f=event.target.files?.[0];event.target.value='';if(f)void importV14(f)}}/>
      </div>
      {memoryLoadError()&&<div role="alert" className={styles.notice}>原记忆读取失败：{memoryLoadError()}。禁止覆盖，请先检查备份。</div>}
      {notice && <div className={styles.notice} role="status" aria-live="polite">{notice}</div>}
      <div className={styles.section}>
        <strong>已保存的记忆 · {entries.length}</strong>
        <div className={styles.actions}><button disabled={streaming||busy||groupId===BACKGROUND_LIBRARY||!entries.length} onClick={()=>{if(window.confirm(`复制 ${entries.length} 条记忆至公共背景库？原库保留，副本默认停用。`))runAsync(async()=>{const n=copyToBackground(entries.map(e=>e.id));await flushVault();setNotice(`已复制 ${n} 条`)})}}>一键允许读取公共背景</button><select aria-label="重要等级筛选" value={levelFilter} onChange={e=>setLevelFilter(e.target.value)}><option value="all">全部等级</option>{levels.map(l=><option key={l}>{l}</option>)}</select></div>
        <div className={styles.actions}><button disabled={streaming||busy||!entries.some(e=>!e.enabled)} onClick={()=>run(()=>{if(window.confirm('启用当前编辑库全部记忆？可能增加输入费用；固定记忆超过预算则整次操作取消。')){try{setAllMemoryEntries(groupId,true);setNotice('本库全部记忆已启用')}catch(error){if(error instanceof Error&&error.message.includes('24000')&&window.confirm('固定记忆超过每库24000字符。是否将超额的重要记忆转为按需检索历史档案，再启用全部？核心人设不会降级。')){const n=setAllMemoryEntries(groupId,true,true);setNotice(`本库全部启用；${n}条重要记忆转为档案`)}else throw error}}})}>一键启用全部</button><button disabled={streaming||busy||!entries.some(e=>e.enabled)} onClick={()=>run(()=>{if(window.confirm('停用本库全部记忆？'))setAllMemoryEntries(groupId,false)})}>一键停用全部</button>
        <button disabled={Object.values(tasks.running).some(Boolean)||Object.values(tasks.jobs).some(j=>j.libraryId===groupId)||tasks.drafts.some(d=>d.libraryId===groupId)||streaming} onClick={()=>run(()=>{if(window.confirm(`删除/清空「${libraryName(groupId,library)}」的全部 ${entries.length} 条记忆并解除所有共享绑定？不可撤销，请先备份。已有聊天原文与历史回复内的快照不会删除。`)){deleteMemoryLibrary(groupId);setManagedId(ownId??BACKGROUND_LIBRARY);reset();setNotice('记忆库已删除或清空')}})}>{groupId===BACKGROUND_LIBRARY||groupId==='legacy'||groupId.startsWith('private:')?'清空此记忆库':'删除此记忆库'}</button></div>
        <input type="search" placeholder="搜索记忆" aria-label="搜索记忆" value={search} onChange={event => setSearch(event.target.value)}/>
        {!entries.length && <small>暂无记忆</small>}
        {entries.filter(item => (item.text+' '+(item.meta?.title??'')).toLowerCase().includes(search.toLowerCase())&&(levelFilter==='all'||(item.meta?.importance??'B')===levelFilter)).map(item => <article className={styles.entry} key={item.id}>
          <div className={styles.actions}><label className={styles.switch}><input type="checkbox" checked={item.enabled} onChange={event => run(() => toggleMemoryEntry(item.id, event.target.checked))}/> {item.enabled ? '启用' : '停用'}</label><small>{TIER_NAMES[item.tier]} · {item.source === 'ai' ? 'AI 总结' : '手动'} · {new Date(item.updatedAt).toLocaleDateString()}</small></div>
          {item.meta?.title&&<div className="w14-entry-title">{item.meta.title}</div>}
          <small className="w14-level">{item.meta?.importance??'B'} · {item.meta?.kind==='diary'?'日记':item.meta?.kind==='theme'?'主题':'记忆'} {item.meta?.from?new Date(item.meta.from).toLocaleDateString():''}</small>
          {editing===item.id?<><textarea aria-label="原位编辑记忆" rows={6} value={draft} onChange={e=>setDraft(e.target.value)}/><label>注入层级 <select value={tier} onChange={e=>setTier(e.target.value as MemoryTier)}>{Object.entries(TIER_NAMES).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label><MetaFieldsV14 meta={inlineMeta} onChange={setInlineMeta}/><div className={styles.actions}><button disabled={!draft.trim()||draft.length>MAX_ENTRY_CHARS||streaming||busy} onClick={()=>runAsync(async()=>{saveMemoryEntry(draft,source,item.id,groupId,tier,inlineMeta);await flushVault();reset();setNotice('已保存')})}>保存</button><button onClick={reset}>取消</button></div></>:<div className={styles.memoryText}>{item.text}</div>}
          {item.meta&&<small>{[...(item.meta.people??[]),...(item.meta.events??[]),...(item.meta.tags??[])].join(' · ')}</small>}
          {groupActive&&session&&preference&&item.tier==='persona'&&<label className={styles.switch}><input type="checkbox" disabled={streaming||!item.enabled||preference.injection==='pure'} checked={preference.anchorPersona?.includes(item.id)??false} onChange={e=>run(()=>{if(window.confirm('修改固定人格原文会改变稳定前缀，可能重建缓存。确定？'))setAnchorPersona(session.id,item.id,e.target.checked)})}/> 固定参考原文（最多2条，独立于 system，不随每轮检索变化）</label>}
          {groupActive&&session&&preference&&(item.tier==='archive'||item.tier==='persona')&&<label className={styles.switch}><input type="checkbox" disabled={streaming||!item.enabled||preference.injection==='pure'||preference.anchorPersona?.includes(item.id)} checked={preference.pinned?.includes(item.id)??false} onChange={e=>run(()=>pinMemory(session.id,item.id,e.target.checked))}/> 下一轮优先携带（预算允许；成功发送后取消指定）</label>}
          <div className={styles.actions}>
            <button disabled={busy||streaming||editing===item.id} onClick={() => { if (draft.trim() && !window.confirm('放弃当前未保存草稿？')) return; setEditing(item.id); setDraft(item.text); setSource(item.source); setTier(item.tier);setInlineMeta(item.meta??{importance:'B'}) }}>编辑</button>
            {groupId!==BACKGROUND_LIBRARY&&<button disabled={busy||streaming} onClick={()=>{if(window.confirm('复制至公共背景库？原记忆保留，副本默认停用。'))runAsync(async()=>{copyToBackground([item.id]);await flushVault();setNotice('已加入公共背景库')})}}>复制到公共背景</button>}
            <button disabled={busy} onClick={() => { if (window.confirm('确定删除这条记忆？')) run(() => { deleteMemoryEntry(item.id); if (editing === item.id) reset(); setNotice('已删除') }) }}>删除</button>
          </div>
        </article>)}
      </div>
      <details className="w14-settings"><summary>设置 / 新建 / AI 草稿</summary>
      <div className={styles.section}>
        <label className={styles.switch}><input type="checkbox" checked={library.enabled} onChange={event => run(() => { setLibraryEnabled(event.target.checked); setNotice('设置已保存') })}/> <strong>聊天时使用记忆库（总开关）</strong></label>
        <small>{entries.length} 条 · 固定记忆已启用 {used.toLocaleString()} / {MAX_MEMORY_CHARS.toLocaleString()} 字符 · 本机保存</small>
      </div>
      {session&&preference&&<div className={styles.section}>
        <strong>注入与检索</strong>
        <label>记忆注入方式 <select disabled={streaming} value={preference.injection} onChange={e=>{const injection=e.target.value as InjectionMode;if(window.confirm('切换注入方式可能重建缓存；纯净模式可能超过模型窗口。确定切换？'))run(()=>setMemoryPreference(session.id,{injection}))}}>
          <option value="standard">完整记忆</option><option value="natural">自然记忆（固定 1500 字符，动态最多 2 条、800 字符）</option><option value="pure">官方纯净（无记忆、无压缩）</option></select></label>
        <label>检索方式 <select disabled={streaming||preference.injection==='pure'} value={preference.retrieval} onChange={e=>{const retrieval=e.target.value as RetrievalMode;if(retrieval==='smart'&&!window.confirm('每轮最多额外调用2次 DeepSeek 官方 API 进行候选筛选，可能产生费用及延迟；会发送候选记忆与近期语境。确定？'))return;run(()=>setMemoryPreference(session.id,{retrieval}))}}><option value="local">本地多轮＋概念＋标签（免费）</option><option value="smart">官方 DeepSeek AI 语义筛选（额外计费）</option><option value="all">预算内尽量全量</option></select></label>
        <small>动态记忆仅当轮有效。自然模式只发送相关的完整条目，过长条目请拆分或切换完整模式。自动整理写入本会话私人草稿，读取范围单独设置。</small>
        <label className={styles.switch}><input type="checkbox" disabled={streaming} checked={preference.toolHistory===false} onChange={e=>run(()=>setMemoryPreference(session.id,{toolHistory:!e.target.checked}))}/>停止携带历史工具资料（保留原对话与续写）</label>
        <label className={styles.switch}><input type="checkbox" disabled={streaming||preference.injection==='pure'} checked={preference.readSummary!==false&&preference.injection!=='pure'} onChange={e=>run(()=>setMemoryPreference(session.id,{readSummary:e.target.checked}))}/>读取已有压缩摘要</label>
        <label className={styles.switch}><input type="checkbox" disabled={streaming} checked={preference.privateMode===true} onChange={e=>run(()=>{if(window.confirm('改变工具设置可能重建缓存；隐私模式关闭联网搜索及读取链接。'))setMemoryPreference(session.id,{privateMode:e.target.checked})})}/> 隐私聊天（禁用网页阅读和搜索）</label>
      </div>}
      <div className={styles.section}>
        <strong>读取范围与分组</strong>
        {session&&preference&&<>
          <label className={styles.switch}><input type="checkbox" disabled={streaming} checked={preference.background===true} onChange={e=>{const background=e.target.checked;if(window.confirm(background?'加入后，本会话将同时读取公共背景库及自己的专属记忆。固定前缀可能重建缓存。确定？':'退出后不再发送公共背景库条目及旧注入快照；历史回复原文不删除，可能仍含相关内容。确定？'))run(()=>setMemoryPreference(session.id,{background}))}}/> 允许读取公共背景</label>
          <strong>同时使用多个共享记忆库（可多选）</strong>
          {groups.filter(g=>g.id!==BACKGROUND_LIBRARY&&!g.id.startsWith('private:')&&library.libraries.some(l=>l.id===g.id)).map(g=><label key={g.id} className={styles.switch}><input type="checkbox" disabled={streaming} checked={activeIds.includes(g.id)} onChange={e=>run(()=>{if(window.confirm('更改读取范围可能重建缓存，确定？'))setSharedLibrary(session.id,g.id,e.target.checked)})}/> {g.name}</label>)}
          {library.bindings[session.id]?.startsWith('private:')&&library.bindings[session.id]!==ownId&&<p>检测到旧版绑定其他会话的专属库，V8 不再读取该库，原数据保留。若确需共享，请在原会话中明确移入公共背景库或手动复制到共享分组。</p>}
          <small>读取：{activeIds.length} 个库</small>
        </>}
        <label>当前编辑的记忆库（切换仅影响管理，不改变读取范围）<select aria-label="选择记忆库" disabled={streaming} value={groupId} onChange={e => chooseGroup(e.target.value)}>{groups.map(g => <option key={g.id} value={g.id}>{g.id===ownId?'本会话专属记忆库':g.name}</option>)}</select></label>
        <input aria-label="记忆库名称" type="text" maxLength={100} placeholder="输入新共享库名称或重命名" value={groupName} onChange={e => setGroupName(e.target.value)}/>
        <div className={styles.actions}><button disabled={!groupName.trim()||streaming} onClick={() => { if (draft.trim() && !window.confirm('新建库会放弃未保存编辑，确定吗？')) return; run(() => { const id = createMemoryLibrary(groupName); setManagedId(id); reset(); setGroupName('') }) }}>新建共享分组</button><button disabled={!groupName.trim()||groupId===BACKGROUND_LIBRARY||streaming} onClick={() => run(() => { renameMemoryLibrary(groupId, groupName); setGroupName('') })}>重命名编辑库</button>{session && <button disabled={streaming} onClick={() => chooseGroup(privateLibraryId(session.id))}>编辑本会话专属库</button>}<button disabled={streaming} onClick={()=>chooseGroup(BACKGROUND_LIBRARY)}>编辑公共背景库</button></div>
        <small>{groupActive?"当前会话可读取":"仅管理"}</small>
      </div>
      <div className={styles.section}>
        <strong>添加记忆</strong>
        <div className={styles.actions}>
          <button type="button" disabled={busy} onClick={() => { if (!draft.trim() || window.confirm('放弃当前未保存草稿？')) reset() }}>手动添加</button>
          <select aria-label="AI 总结范围" value={range} disabled={busy || !!job} onChange={event => setRange(event.target.value)}>
            {[10, 30, 50, 100].map(n => <option key={n} value={String(n)}>最近 {n} 轮</option>)}
            <option value="all">全部历史</option><option value="custom">自定义范围</option>
          </select>
          <button type="button" disabled={busy || !!job || !available || !groupActive} onClick={summarize}>AI 分批总结</button>
        </div>
        {range === 'custom' && <div className={styles.actions}><label>第 <input type="number" min={1} max={available} value={from} disabled={busy || !!job} onChange={e => setFrom(Number(e.target.value))}/> 轮</label><label>至 <input type="number" min={1} max={available} value={to} disabled={busy || !!job} onChange={e => setTo(Number(e.target.value))}/> 轮</label></div>}
        <small>可总结 {available} 轮 · 额外 API</small>
        {job && <div className={styles.entry}>
          <strong>{job.kind === 'auto' ? '自动整理' : '手动总结'} · {busy ? '进行中' : '已暂停 / 待继续'}</strong>
          <progress value={job.done} max={job.done + job.queue.length}/><small>已完成 {job.done} / {job.done + job.queue.length} 批（遇到超长会自动增加批次）</small>
          {job.error && <p role="alert">{job.error}</p>}
          <div className={styles.actions}>
            {busy ? <button onClick={() => cancelMemoryJob(job.sessionId)}>暂停</button> : <><button onClick={() => runAsync(() => resumeMemoryJob(job.sessionId, useSettings.getState().apiKey ?? ''))}>继续未完成批次</button><button onClick={() => { if (window.confirm('放弃剩余批次？已生成的草稿会保留。')) run(() => discardMemoryJob(job.sessionId)) }}>放弃剩余批次</button></>}
          </div>
        </div>}
        {!editing&&<><label>记忆层级 <select value={tier} onChange={e => setTier(e.target.value as MemoryTier)}>{Object.entries(TIER_NAMES).map(([id,name]) => <option key={id} value={id}>{name}</option>)}</select></label>
        <textarea aria-label="记忆内容" placeholder="写下你希望 AI 记住的人设、偏好、约定或重要经历…" value={draft} disabled={busy} onChange={event => setDraft(event.target.value)} rows={6}/>
        <small>{source === 'ai' ? 'AI 草稿' : '手动记忆'} · {draft.length} / {MAX_ENTRY_CHARS} 字符</small>
        <div className={styles.actions}>
          <button className={styles.primary} disabled={busy || !draft.trim() || draft.length > MAX_ENTRY_CHARS} onClick={() => run(() => { if(!groupId.startsWith('private:')&&!window.confirm('保存到可共享的记忆库？所有已加入该库的会话都可能读取此内容。'))return; saveMemoryEntry(draft, source, editing, groupId, tier); reset(); setNotice('记忆已保存') })}>保存记忆</button>
          <button disabled={busy} onClick={reset}>清空草稿</button>
        </div></>}
      </div>
      <div className={styles.section}>
        <strong>自动整理（当前聊天）</strong>
        <label className={styles.switch}><input type="checkbox" disabled={!session} checked={auto.enabled} onChange={e => { if (!session) return; const enabled = e.target.checked; if (enabled && !window.confirm('开启后每达到设定轮数将额外调用 API 并计费，结果仅进入待审核区，是否开启？')) return; run(() => configureAuto(session, enabled, Number(interval || auto.every))) }}/> 每隔指定轮数自动整理</label>
        <div className={styles.actions}><label>每 <input type="number" min={1} max={1000} value={interval || auto.every} disabled={!session} onChange={e => setInterval(e.target.value)}/> 轮</label><button disabled={!session} onClick={() => { if (session) run(() => { configureAuto(session, auto.enabled, Number(interval || auto.every)); setInterval(''); setNotice('自动整理间隔已保存') }) }}>保存间隔</button></div>
        <small>已积累 {auto.pending.length}/{auto.every} 轮</small>
        <label>自定义总结偏好（不改变普通聊天提示词）<textarea key={tasks.prompt} defaultValue={tasks.prompt} maxLength={2000} rows={4} onBlur={e => run(() => setSummaryPrompt(e.target.value))}/></label>
      </div>
      <div className={styles.section}>
        <strong>待审核的 AI 记忆草稿 · {visibleDrafts.length} 条</strong>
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
      </details>
      <MemoryToolsV14 key={groupId} session={session} groupId={groupId} entries={entries} disabled={streaming||busy||importing}/>
    </div>
  </Modal>
}
