import { useRef,useState } from 'react'
import { openFavoriteAt,useChatStore,savePersonaFromReply } from '../../services/chat/store.js'
import { exportFavorites,importFavorites,removeFavorite,useFavorites,createFavoriteFolder,renameFavoriteFolder,deleteFavoriteFolder,moveFavorites,type Favorite } from '../../services/favorites.js'
import { saveFile } from '../../utils/saveFile.js'
import { Modal } from '../base/Modal.js'
import { Button } from '../base/Button.js'
export const FavoritesDialog=({onClose,onJump}:{onClose:()=>void;onJump?:()=>void})=>{
  const items=useFavorites(s=>s.items),folders=useFavorites(s=>s.folders),placements=useFavorites(s=>s.placements),sessions=useChatStore(s=>s.sessions)
  const [sessionId,setSessionId]=useState<string|null>(null),[groupId,setGroupId]=useState<string|null>(null)
  const [query,setQuery]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false)
  const [bulk,setBulk]=useState(false),[selected,setSelected]=useState<string[]>([]),[destination,setDestination]=useState('')
  const input=useRef<HTMLInputElement>(null)
  const titleOf=(id:string)=>sessions.find(s=>s.id===id)?.title||items.find(x=>x.sessionId===id)?.title||folders.find(f=>f.sessionId===id)?.title||'未命名对话'
  const groupOf=(item:Favorite)=>placements.find(p=>p.sessionId===item.sessionId&&p.messageId===item.messageId)?.groupId||''
  const ids=[...new Set([...items.map(x=>x.sessionId),...folders.map(f=>f.sessionId)])]
  const needle=query.trim().toLowerCase()
  const matches=(item:Favorite)=>(titleOf(item.sessionId)+'\n'+(folders.find(f=>f.id===groupOf(item))?.name||'未分组')+'\n'+item.text).toLowerCase().includes(needle)
  const selectedSession=sessionId!==null&&ids.includes(sessionId)?sessionId:null
  const sessionFolders=folders.filter(f=>f.sessionId===selectedSession)
  const selectedGroup=groupId!==null&&(groupId===''||sessionFolders.some(f=>f.id===groupId))?groupId:null
  const activeItems=items.filter(x=>x.sessionId===selectedSession)
  const visible=needle?items.filter(matches):selectedGroup!==null?activeItems.filter(x=>groupOf(x)===selectedGroup):[]
  const resetSelection=()=>{setBulk(false);setSelected([]);setDestination('')}
  const navigate=(id:string|null,g:string|null)=>{setSessionId(id);setGroupId(g);setQuery('');resetSelection()}
  const act=async(fn:()=>Promise<unknown>,success:string)=>{try{await fn();setNotice(success)}catch(e){setNotice(e instanceof Error?e.message:'保存失败')}}
  const jump=async(item:Favorite)=>{setBusy(true);setNotice('');try{await openFavoriteAt(item.sessionId,item.messageId);onJump?.();onClose()}catch(e){setNotice(e instanceof Error?e.message:'无法跳转')}finally{setBusy(false)}}
  const actions={display:'flex',flexWrap:'wrap' as const,gap:8,alignItems:'center',paddingTop:8}
  const field={boxSizing:'border-box' as const,border:'1px solid var(--dsw-alias-border-l2)',borderRadius:8,padding:8,background:'var(--dsw-alias-bg-base)',color:'var(--dsw-alias-label-primary)',maxWidth:'100%'}
  const tile={...field,width:'100%',display:'flex',alignItems:'center',justifyContent:'space-between',gap:10,textAlign:'left' as const,cursor:'pointer',padding:12}
  const addFolder=()=>{if(selectedSession===null)return;const name=window.prompt('新建分组名称');if(name===null)return;act(()=>createFavoriteFolder(selectedSession,titleOf(selectedSession),name),'分组已创建')}
  const chosen=selected.filter(id=>visible.some(x=>x.sessionId===selectedSession&&x.messageId===id))
  return <Modal title="回复收藏夹" closable motion="sheet" onClose={onClose}>
    <div data-no-sheet-drag style={{display:'grid',gap:12,maxHeight:'65dvh',overflowY:'auto'}}>
      <input type="search" aria-label="搜索全部收藏" placeholder="搜索对话、分组或收藏内容" value={query} onChange={e=>{setQuery(e.target.value);resetSelection()}} style={{...field,width:'100%'}}/>
      <small>共 {items.length} 条收藏 · 仅存本机，不发送给 API</small>
      <div style={actions}><Button size="s" variant="outlined" onClick={()=>{void Promise.resolve().then(async()=>saveFile(new File([await exportFavorites()],'white-favorites.json',{type:'application/json'}))).catch(e=>setNotice(e instanceof Error?e.message:'导出失败'))}}>导出收藏</Button><Button size="s" variant="outlined" onClick={()=>input.current?.click()}>合并导入收藏</Button><input ref={input} type="file" accept=".json,application/json" hidden onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void f.text().then(async raw=>{const result=await importFavorites(raw);setNotice(`合并完成：新增 ${result.added} 条，跳过重复 ${result.skipped} 条，现有 ${result.total} 条收藏`)}).catch(e=>setNotice(e instanceof Error?e.message:'导入失败'))}}/></div>
      {notice&&<small role="status">{notice}</small>}
      {needle?<div style={actions}><strong>全部收藏搜索 · {visible.length} 条</strong><Button size="s" variant="outlined" onClick={()=>setQuery('')}>退出搜索</Button></div>:selectedSession===null?<>
        <strong>按对话查看</strong>
        {!ids.length&&<p>还没有收藏。在 AI 回复下方点击 ☆ 添加。</p>}
        {ids.map(id=><button type="button" key={id} style={tile} onClick={()=>navigate(id,null)}><span style={{overflowWrap:'anywhere'}}><strong>▱ {titleOf(id)}</strong><br/><small>{folders.filter(f=>f.sessionId===id).length} 个分组 · {items.filter(x=>x.sessionId===id).length} 条收藏</small></span><span aria-hidden="true">›</span></button>)}
      </>:<>
        <div style={actions}><Button size="s" variant="outlined" onClick={()=>navigate(selectedGroup===null?null:selectedSession,null)}>‹ {selectedGroup===null?'全部对话':'返回分组'}</Button><strong style={{overflowWrap:'anywhere'}}>{titleOf(selectedSession)}{selectedGroup!==null?' / '+(sessionFolders.find(f=>f.id===selectedGroup)?.name||'未分组'):''}</strong></div>
        {!sessions.some(s=>s.id===selectedSession)&&<small>原会话不在当前设备，仍可查看收藏内容。</small>}
        {selectedGroup===null?<>
          <Button size="s" variant="outlined" onClick={addFolder}>＋ 新建分组</Button>
          <button type="button" style={tile} onClick={()=>navigate(selectedSession,'')}><span>▱ 未分组 · {activeItems.filter(x=>!groupOf(x)).length} 条</span><span aria-hidden="true">›</span></button>
          {sessionFolders.map(f=><div key={f.id} style={{display:'grid',gap:4}}><button type="button" style={tile} onClick={()=>navigate(selectedSession,f.id)}><span style={{overflowWrap:'anywhere'}}>▱ {f.name} · {activeItems.filter(x=>groupOf(x)===f.id).length} 条</span><span aria-hidden="true">›</span></button><div style={actions}><Button size="s" variant="outlined" onClick={()=>{const name=window.prompt('重命名分组',f.name);if(name!==null)act(()=>renameFavoriteFolder(f.id,name),'分组已重命名')}}>重命名</Button><Button size="s" variant="outlined" onClick={()=>{if(window.confirm('删除分组？其中的收藏将移到未分组，不会删除收藏。'))act(()=>deleteFavoriteFolder(f.id),'分组已删除，收藏已回到未分组')}}>删除分组</Button></div></div>)}
        </>:<>
          <div style={actions}><small>{visible.length} 条收藏</small><Button size="s" variant="outlined" onClick={()=>{if(bulk)resetSelection();else setBulk(true)}}>{bulk?'退出多选':'批量移动'}</Button>{bulk&&<Button size="s" variant="outlined" onClick={()=>setSelected(chosen.length===visible.length?[]:visible.map(x=>x.messageId))}>{chosen.length===visible.length?'取消全选':'全选'}</Button>}</div>
          {bulk&&<div style={actions}><small>已选 {chosen.length} 条</small><select aria-label="批量移动目标" style={field} value={destination} onChange={e=>setDestination(e.target.value)}><option value="">选择目标分组</option><option value="__ungrouped">未分组</option>{sessionFolders.filter(f=>f.id!==selectedGroup).map(f=><option key={f.id} value={f.id}>{f.name}</option>)}</select><Button size="s" disabled={!chosen.length||!destination} onClick={()=>act(async()=>{await moveFavorites(selectedSession,chosen,destination==='__ungrouped'?null:destination);resetSelection()},'已移动收藏')}>移动</Button></div>}
          {!visible.length&&<p>这个分组还没有收藏。</p>}
        </>}
      </>}
      {(needle||selectedGroup!==null)&&visible.map(item=><article key={JSON.stringify([item.sessionId,item.messageId])} style={{borderTop:'1px solid var(--dsw-alias-border-l2)',padding:'10px 0'}}>
        {bulk&&!needle&&<label><input type="checkbox" checked={chosen.includes(item.messageId)} onChange={e=>setSelected(prev=>e.target.checked?[...prev,item.messageId]:prev.filter(id=>id!==item.messageId))}/> 选择此收藏 </label>}
        <small>{needle?titleOf(item.sessionId)+' / '+(folders.find(f=>f.id===groupOf(item))?.name||'未分组')+' · ':''}{new Date(item.savedAt).toLocaleString()}</small>
        <details><summary style={{cursor:'pointer',overflowWrap:'anywhere'}}>{item.text.slice(0,80)}{item.text.length>80?'…':''}</summary><div style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',padding:'8px 0'}}>{item.text}</div></details>
        <div style={actions}><Button size="s" variant="outlined" disabled={busy||!sessions.some(s=>s.id===item.sessionId)} onClick={()=>{void jump(item)}}>跳转到原对话</Button><Button size="s" variant="outlined" disabled={busy||!sessions.some(s=>s.id===item.sessionId)} onClick={()=>{if(window.confirm('将原始问答保存至原会话的人格原文库？'))void act(()=>savePersonaFromReply(item.sessionId,item.messageId),'人格原文已保存')}}>转为人格原文</Button><select aria-label="移动收藏到分组"  style={field} value={groupOf(item)} onChange={e=>act(()=>moveFavorites(item.sessionId,[item.messageId],e.target.value||null),'已移动收藏')}><option value="">未分组</option>{folders.filter(f=>f.sessionId===item.sessionId).map(f=><option key={f.id} value={f.id}>{f.name}</option>)}</select><Button size="s" variant="outlined" onClick={()=>{if(window.confirm('取消收藏？不会删除原回复。'))act(()=>removeFavorite(item.sessionId,item.messageId),'已取消收藏')}}>取消收藏</Button></div>
      </article>)}
    </div>
  </Modal>
}
