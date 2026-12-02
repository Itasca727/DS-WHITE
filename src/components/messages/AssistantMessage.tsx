import { useFavorites, toggleFavorite } from '../../services/favorites.js'
import { showToast } from '../base/toastState.js'
import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo, useEffect } from 'react'
import { IconRefreshOutline16, IconWarningOutline16 } from '../base/icons.js'
import { describeReply } from '../../services/chat/describe.js'
import { canContinueReply } from '../../services/chat/reply.js'
import { continueReply, regenerateReply, useChatStore, savePersonaFromReply } from '../../services/chat/store.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import type { AssistantMessage as AssistantMessageType } from '../../services/chat/types.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { IconButton } from '../base/IconButton.js'
import { startThinkingSound } from '../../utils/sound.js'
import { Button } from '../base/Button.js'
import { Markdown } from '../markdown/Markdown.js'
import { SiteThumbnails } from '../search/SiteLogo.js'
import { toggleSearchPanel, useSearchPanel } from '../search/searchPanelState.js'
import { ReadAloudButton } from './ReadAloudButton.js'
import { CopyButton } from './CopyButton.js'
import { ReplyArea } from './ReplyArea.js'
import { useReplyView } from './useReplyView.js'
import {
  BranchSwitcher,
  type MessageVersions,
  type SelectMessageVersion,
} from './BranchSwitcher.js'
import styles from './AssistantMessage.module.css'

const TOP_UP_URL = 'https://platform.deepseek.com/top_up'

export const AssistantMessage = memo(function AssistantMessage({
  sessionId,
  message,
  isLast,
  streaming,
  busy,
  versions,
  onSelectVersion,
}: {
  sessionId: string
  message: AssistantMessageType
  isLast: boolean
  streaming: boolean
  busy: boolean
  versions: MessageVersions
  onSelectVersion: SelectMessageVersion
}) {
  const t = useTranslate()
  const view = useReplyView(message, streaming)
  const panelEntry = useSearchPanel((state) => state.entry)
  const notice = streaming ? null : describeReply(message)
  // 安全拒绝：已下发的思考与正文按协议丢弃，只显示模板答复。
  const refused = message.stopReason === 'refusal'
  const answer = refused ? null : view.answer
  const responseText = [answer?.text, notice?.presentation === 'response' ? notice.text : null]
    .filter(Boolean)
    .join('\n\n')
  const copyText = responseText || notice?.text
  const favorited = useFavorites(state => state.items.some(x => x.sessionId === sessionId && x.messageId === message.id))
  const compacting = useChatStore((state) => streaming && Boolean(state.compacting[sessionId]))
  const waiting =
    compacting || (streaming && view.steps.length === 0 && !view.answer && !message.thinking)
  const summaryEntry = `${message.id}-summary`
  // 深度思考中：开始时一声轻鸣，之后随光点呼吸；正文开始输出就停
  const deepThinking = streaming && !!message.thinking && !view.answer
  useEffect(() => (deepThinking ? startThinkingSound() : undefined), [deepThinking])
  return (
    <div className={styles.message}>
      {refused ? null : (
        <ReplyArea
          message={message}
          view={view}
          streaming={streaming}
          hasResponse={!!responseText}
        />
      )}
      {answer ? (
        <Markdown
          className="ds-assistant-message-main-content"
          content={answer.markdown}
          loading={streaming}
          cacheKey={message.id}
          disableLink={false}
          sources={view.sources}
        />
      ) : null}
      {waiting ? (
        <div className={styles.waiting} role="status" aria-label={t('messageThinking')}>
          <span className={styles.waitingDots} aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span className={styles.waitingText}>{t(compacting ? 'whiteCompacting' : 'whiteWaiting')}</span>
        </div>
      ) : null}
      {notice?.presentation === 'response' ? (
        <Markdown
          className="ds-assistant-message-main-content"
          content={notice.text}
          loading={false}
          cacheKey={`${message.id}-template`}
          disableLink={false}
        />
      ) : notice ? (
        <div className={styles.notice}>
          <IconWarningOutline16 />
          <span>
            {notice.text}
            {notice.action === 'apiKey' ? (
              <>
                {' '}
                <button
                  type="button"
                  className={styles.noticeAction}
                  onClick={() => openSettings('data')}
                >
                  {t('changeApiKey')}
                </button>
              </>
            ) : null}
            {notice.action === 'topUp' ? (
              <>
                {' '}
                <a
                  className={styles.noticeAction}
                  href={TOP_UP_URL}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t('topUp')}
                </a>
              </>
            ) : null}
          </span>
        </div>
      ) : null}
      {!streaming && !refused && view.searchResults.length > 0 ? (
        <div
          className={clsx(styles.summary, panelEntry === summaryEntry && styles.summaryActive)}
          onClick={() => toggleSearchPanel(summaryEntry, view.searchResults)}
        >
          <SiteThumbnails sources={view.searchResults} />
          <span>
            {t(
              view.searchResults.length === 1 ? 'messageSearchSummary' : 'messageSearchSummaries',
              { count: view.searchResults.length }
            )}
          </span>
        </div>
      ) : null}
      {!streaming && message.memoryTrace && <details style={{fontSize:12,margin:'8px 0',overflowWrap:'anywhere'}}>
        <summary>记忆调用 · {message.memoryTrace.fixed.length+(message.memoryArchive?.entries.length??0)+(message.compactionRecall?.length??0)} 条（本轮新增/固定）</summary>
        <div style={{whiteSpace:'pre-wrap'}}>注入：{({standard:'标准',natural:'自然人格',pure:'纯净'})[message.memoryTrace.injection]}；检索：{message.memoryTrace.retrieval==='smart'?'官方 API 筛选':message.memoryTrace.retrieval==='all'?'尽量全量':'本地'}；额外筛选请求 {message.memoryTrace.calls} 次；压缩摘要 {message.memoryTrace.summaryChars} 字符。</div>
        <small>以下是本轮组装请求的资料快照，不代表模型一定采用，也不含历史轮次重复回传的所有快照。失败的回答可能未成功送达服务端。</small>
        {message.memoryTrace.notes.map((note,i)=><div key={i}>{note}</div>)}
        {message.memoryTrace.fixed.map(item=><details key={item.id}><summary>{item.scope?item.scope+' · ':''}固定 · {item.tier==='core'?'核心人设':item.tier==='persona'?'人格原文':'重要记忆'}</summary><div style={{whiteSpace:'pre-wrap'}}>{item.text}</div></details>)}
        {message.memoryArchive?.entries.map(item=><details key={item.id}><summary>{item.scope?item.scope+' · ':''}{item.tier==='persona'?'人格原文':'历史档案'} · {item.reason??'历史快照'}</summary><div style={{whiteSpace:'pre-wrap'}}>{item.text}</div></details>)}
        {message.compactionRecall?.map(item=><details key={item.userId}><summary>压缩原文召回</summary><div style={{whiteSpace:'pre-wrap'}}>{item.text}</div></details>)}
      </details>}
      {streaming ? null : (
        <div className={styles.bottom}>
          <BranchSwitcher versions={versions} disabled={busy} onSelect={onSelectVersion} />
          <div className={clsx(styles.actions, isLast && styles.alwaysShow)}>
            {copyText ? <CopyButton text={copyText} /> : null}
            {responseText && !refused && (message.status === 'done' || message.status === 'stopped') ? <IconButton icon={<span aria-hidden="true" style={{fontSize:18,lineHeight:1,color:favorited?'#d69b31':undefined}}>{favorited?'★':'☆'}</span>} tooltip={favorited?'取消收藏':'收藏回复'} tooltipPlacement="bottom" onClick={() => {try { const title=useChatStore.getState().sessions.find(s=>s.id===sessionId)?.title || '未命名对话'; showToast(toggleFavorite(sessionId,message.id,title,responseText)?'已收藏回复':'已取消收藏') } catch {showToast('收藏保存失败，请检查本机存储空间')} }} /> : null}
            {responseText && !refused && (message.status==='done'||message.status==='stopped') ? <IconButton icon={<span aria-hidden="true" style={{fontSize:16}}>◇</span>} tooltip="保存原始问答为人格记忆" tooltipPlacement="bottom" onClick={()=>{if(window.confirm('保存此轮原始问答至本会话绑定库的人格原文层？启用后可能按需发送给官方 API。'))void savePersonaFromReply(sessionId,message.id).then(()=>showToast('人格原文已保存')).catch(e=>showToast(e instanceof Error?e.message:'保存失败'))}}/> : null}
            {responseText && !refused ? (
              <ReadAloudButton messageId={message.id} text={responseText} />
            ) : null}
            <IconButton
              icon={<IconRefreshOutline16 />}
              tooltip={t('regenerate')}
              tooltipPlacement="bottom"
              disabled={busy || refused}
              onClick={() => {
                stopReadAloud()
                regenerateReply(sessionId, message.id)
              }}
            />
          </div>
          {isLast && canContinueReply(message) ? (
            <Button
              variant="outlined"
              size="s"
              className={styles.continueButton}
              disabled={busy}
              onClick={() => {
                stopReadAloud()
                continueReply(sessionId, message.id)
              }}
            >
              {t('continueGenerating')}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  )
})
