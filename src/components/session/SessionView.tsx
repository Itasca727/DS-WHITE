// WHITE V11 source upgrade
import clsx from 'clsx'
import { useEffect, useState } from 'react'
import { useIsMobile, useNoPageBounce } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import type { Session } from '../../services/chat/types.js'
import { IconDataOutline16 } from '../base/icons.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { MessageList } from '../messages/MessageList.js'
import { RoundSelectBar } from '../messages/RoundSelectBar.js'
import { useRoundSelection } from '../messages/roundSelection.js'
import { CacheDiagnosticsDialog } from './CacheDiagnosticsDialog.js'
import { useCacheDiagnostics,cacheAlert } from '../../services/api/cacheDiagnostics.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import { CacheBadge, lastCacheRate } from './CacheBadge.js'
import { ContextPanel } from './ContextPanel.js'
import { FavoritesDialog } from './FavoritesDialog.js'
import { MemoryLibraryDialog } from './MemoryLibraryDialog.js'
import { MobileHeader } from './MobileHeader.js'
import styles from './SessionView.module.css'

/** 会话页：标题栏（移动端为顶栏）+ 消息列表，输入框吸底 */
export const SessionView = ({
  session,
  streaming,
  siderCollapsed,
}: {
  session: Session
  streaming: boolean
  siderCollapsed: boolean
}) => {
  const t = useTranslate()
  const selecting = useRoundSelection((state) => state.sessionId === session.id)
  const [swapped, setSwapped] = useState(false)
  useEffect(() => {
    if (selecting) {
      setSwapped(true)
    }
  }, [selecting])
  const isMobile = useIsMobile()
  const title = session.title || t('untitledChat')
  const [contextOpen, setContextOpen] = useState(false)
  const [cacheOpen, setCacheOpen] = useState(false)
  const {records,enabled,autoCheck,threshold,minTokens}=useCacheDiagnostics()
  const alert=enabled&&autoCheck?cacheAlert(records,session.id,threshold,minTokens):undefined
  const lastReply=[...getVisibleMessages(session)].reverse().find(m=>m.role==='assistant'&&m.status==='done')
  const lastRecord=lastReply?records.find(r=>r.kind==='chat'&&r.scope===session.id&&r.replyId===lastReply.id):undefined
  const actualRate=lastRecord?(lastRecord.status==='complete'&&lastRecord.usage?.prompt_tokens?Math.floor(lastRecord.usage.prompt_cache_hit_tokens/lastRecord.usage.prompt_tokens*1000)/10:null):lastCacheRate(session)
  const [memoryOpen, setMemoryOpen] = useState(false)
  const [favoritesOpen, setFavoritesOpen] = useState(false)
  const inputRef = useNoPageBounce<HTMLDivElement>(isMobile)
  return (
    <div className={styles.view}>
      {isMobile ? (
        <MobileHeader title={title} onContext={() => setContextOpen(true)} />
      ) : (
        <div className={styles.header}>
          <div className={clsx(styles.title, siderCollapsed && styles.withCollapsedSider)}>
            <span className={styles.titleText}>{title}</span>
          </div>
          <button
            className={styles.contextButton}
            type="button"
            onClick={() => setContextOpen(true)}
          >
            <IconDataOutline16 />
            {t('contextManagerButton')}
          </button>
        </div>
      )}
      <MessageList
        session={session}
        streaming={streaming}
        footer={
          <div ref={inputRef} className={styles.inputContainer}>
            {selecting ? (
              <RoundSelectBar session={session} />
            ) : (
              // 从多选退回时，输入框轻轻升起，而不是直接冒出来
              <div className={styles.inputSwap} data-motion={swapped ? 'rise' : undefined}>
                <ChatInput sessionId={session.id} />
                <div className={styles.inputFoot}>
                  <span className={styles.caveat}>{t('contentCaveat')}</span>
                  <button type="button" className={styles.cacheButton} onClick={() => setCacheOpen(true)} aria-label="打开缓存诊断"><CacheBadge rate={actualRate} /><span>{alert?'⚠ 缓存诊断':'诊断'}</span></button>
                </div>
              </div>
            )}
          </div>
        }
      />
      {cacheOpen && <CacheDiagnosticsDialog sessionId={session.id} onClose={() => setCacheOpen(false)} />}
      {contextOpen && (
        <ContextPanel session={session} onClose={() => setContextOpen(false)} onMemory={() => { setContextOpen(false); setMemoryOpen(true) }} onFavorites={() => { setContextOpen(false); setFavoritesOpen(true) }} />
      )}
      {favoritesOpen && <FavoritesDialog onClose={() => setFavoritesOpen(false)} />}
      {memoryOpen && <MemoryLibraryDialog onClose={() => setMemoryOpen(false)} />}
    </div>
  )
}
