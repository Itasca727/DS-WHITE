import type { Compaction,CompactionBlock } from './types.js'
import { compactionSourceMark,compactionRoundTokens,canInterRound } from './compaction.js'
import { verifyRequest } from './inter-core.js'
import { summarizeRounds,type InterProgress } from './inter.js'
import { withoutLinkedMemories,saveReviewedMemories } from '../memoryLibrary.js'
import { flushVault } from '../privacyVault.js'
import { semanticScores } from '../semanticIndex.js'
import type { MemoryMeta,RetrievalDecision } from '../memoryV14.js'
// WHITE V11 source upgrade
import { create } from 'zustand'
import { makeReviewJob,chooseReviewGroup,splitReviewGroup,eligibleReviewRounds,acceptedReviewBlocks,mergeReviewBlocks,reviewCounts,runReviewGroups,type ReviewJob,type ReviewMode,type ReviewProgress } from './reviewCompaction.js'
import { generateReviewText,reviewTextIssue } from './compaction.js'
import { buildAccountedRequest,previewContextRequest,compressedSourceStats } from './contextPreview.js'
import { measureRequest } from '../api/requestBudget.js'
import { assessWindow,windowEvidence,windowConfig,requestFiles } from '../api/windowBudget.js'
import { useCacheDiagnostics } from '../api/cacheDiagnostics.js'
import { createId } from '../../utils/id.js'
import { ApiError, streamMessage } from '../api/client.js'
import type { ChatModel, CreateMessageRequest } from '../api/types.js'
import { extractFileIds, getFileErrorCode, isRetryableApiError } from '../api/errors.js'
import { cancelUpload, describeUploadError, uploadAttachment, useUploads } from '../attachments.js'
import { UnsupportedImageError } from '../imageFormat.js'
import { useSettings } from '../settings.js'
import { activeMemoryLibraries, fixedSnapshotEntries,   fixedSnapshotText,   archiveAuthorizer, archiveSnapshotText,  snapshotArchive, useMemoryLibrary, memoryPreference, dynamicMemoryEntries, privateLibraryId, saveMemoryEntry, MAX_ENTRY_CHARS, consumeMemoryPins } from '../memoryLibrary.js'
import { recentMemoryContext, smartSelect } from './smartMemory.js'
import { selectCompactionRecall, compactionRecallAuthorizer, compactionRecallText } from './compactionRecall.js'
import { yesterdayDiary,noteMemoryReply } from './memoryTasks.js'
import { appendBranch, getVisibleMessages, normalizeSession, revealMessage, selectVersion } from './branches.js'
import * as db from './db.js'
import { deleteRoundsFromSession } from './deleteRounds.js'
import {
  compactionSystem,
  getCompactionTrigger,
  pickRoundsToCompact,
  validCompaction,
  validManualCompaction,
  canCompactRound,
  withoutCompacted,
} from './compaction.js'
import {
  clearAllDrafts,
  clearDraft,
  clearSentDraft,
  getDraft,
  prepareDraftMessage,
} from './drafts.js'
import { createLatestReminder } from './latestReminder.js'
import { applyCompactionVersion, appendCompactionVersion, compressionFields, rollbackCompactionVersion, restoreAllCompaction, restoreCompactionBlock } from './compactionVersions.js'
import {
  applyEvent,
  canContinueReply,
  getContextRounds,
  getReplyText,
  settleReply,
} from './reply.js'
import {
  buildSummary,
  isCoreRound,
  RECENT_ROUNDS,
} from './context.js'
import {
  toSessionSummary,
  type AssistantMessage,
  type FileAttachment,
  type Message,
  type Session,
  type SessionSummary,
  type SummaryBlock,
  type UserMessage,
} from './types.js'

/** deepseek-flash 同时支持深度思考与图片输入 */
const MODEL: ChatModel = 'deepseek-flash'
/** 所有生成请求统一携带的助手身份说明 */
const SYSTEM_PROMPT = '该助手为DeepSeek，由深度求索公司创造。'
/** 保留最近打开的详情；当前会话、生成中及尚未成功保存的会话不淘汰。 */
const SESSION_CACHE_LIMIT = 5
/** 安全审核固定开启，所有请求都走扩展模式 */
const SAFETY_CHECK = { level: 'high' } as const
/** 服务端判定 file_id 失效后，重新补传并重发的最多次数（不含首次请求） */
const FILE_RETRY_LIMIT = 2
/** 「图片格式不支持」时逐张剔除后重发的次数上限（每次剔除报错点名的那张） */
const IMAGE_RETRY_LIMIT = 8
/** 退避基数，第 n 次重试等待 2^n 倍；连续失败达到上限就放弃，把原始报错展示出来 */
const FILE_RETRY_BASE_DELAY = 1000

/** 阅读链接始终开启，智能搜索开关控制是否另行声明搜索工具（含边想边搜）。 */
const serverTools = (search: boolean): CreateMessageRequest['tools'] => {
  const tools: CreateMessageRequest['tools'] = [
    { type: 'deepseek_read_url', name: 'deepseek_read_url' },
  ]
  if (search) {
    tools.push({ type: 'deepseek_web_search', name: 'deepseek_web_search' })
  }
  return tools
}

/** 允许自动补标题的请求；手动重命名后取消本轮标题写入，包含主动清空标题的情况。 */
const titleRequests = new Set<AbortController>()

type ChatState = {
  ready: boolean
  initError: boolean
  /** 历史导入或全部删除期间锁定交互，提交成功前仍展示原有记录。 */
  importingHistory: boolean
  /** 仅列表元数据，按 updatedAt 降序；流式消息更新不会改变此数组。 */
  sessions: SessionSummary[]
  sessionCache: Record<string, Session>
  sessionLoadErrors: Record<string, boolean>
  sessionSaveErrors: Record<string, boolean>
  /** null 表示新对话（欢迎页） */
  activeId: string | null
  /** 在后台生成完、还没点开看过的对话 */
  unread: Record<string, true>
  /** 正在生成回复的会话 */
  streaming: Record<string, AbortController>
  /** 最近一次上下文组装的结果，供记忆控制台查看。 */
  contextDebug: Record<string, ContextDebug>
  /** 正在整理更早记忆（自动压缩）的会话 */
  compacting: Record<string, boolean>
  reviewProgressV131: Record<string,ReviewProgress|undefined>
  /** 搜索结果点进来时要定位到的消息；对话列表消费后清空 */
  jumpTarget: { sessionId: string; messageId: string; nonce: number } | null
}

export type ContextDebug = {
  summary: string
  recall: { id: string; text: string; score: number }[]
  coreRounds: number
  recentRounds: number
  tokens: number
}

const UNREAD_KEY = 'chat-demo:unread'

const readUnread = (): Record<string, true> => {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(UNREAD_KEY) ?? '[]')
    return Array.isArray(ids) ? Object.fromEntries(ids.map((id) => [String(id), true as const])) : {}
  } catch {
    return {}
  }
}

export const useChatStore = create<ChatState>(() => ({
  ready: false,
  initError: false,
  importingHistory: false,
  sessions: [],
  sessionCache: {},
  sessionLoadErrors: {},
  sessionSaveErrors: {},
  activeId: null,
  unread: readUnread(),
  streaming: {},
  contextDebug: {},
  compacting: {},
  reviewProgressV131: {},
  jumpTarget: null,
}))

const { getState: get, setState: set } = useChatStore

const saveUnread = (unread: Record<string, true>) => {
  try {
    localStorage.setItem(UNREAD_KEY, JSON.stringify(Object.keys(unread)))
  } catch {
    // 存储不可用时只在内存中记录
  }
}

/** 标记 / 清除「生成完还没看」 */
const setUnread = (id: string, value: boolean) => {
  const current = get().unread
  if (Boolean(current[id]) === value) {
    return
  }
  const unread: Record<string, true> = value
    ? { ...current, [id]: true }
    : Object.fromEntries(Object.entries(current).filter(([key]) => key !== id))
  set({ unread })
  saveUnread(unread)
}

const sortSessions = (sessions: SessionSummary[]) =>
  [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)

/** 置顶 / 取消置顶：不改更新时间，取消后回到原来按时间的位置 */
export const setSessionPinned = (id: string, pinned: boolean) => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return
  }
  const apply = <T extends SessionSummary>(session: T): T => {
    const next = { ...session, pinned: pinned || undefined }
    if (!pinned) {
      delete next.pinned
    }
    return next
  }
  if (getSession(id)) {
    updateSession(id, apply)
    persist(id)
  } else {
    set((state) => ({
      sessions: state.sessions.map((session) => (session.id === id ? apply(session) : session)),
    }))
    void db.updateSessionMeta(id, { pinned }).catch(db.reportStorageError('pin session'))
  }
}

const getSession = (id: string) => {
  const cache = get().sessionCache
  return Object.hasOwn(cache, id) ? cache[id] : undefined
}

/** Explicit user action: save the original question and selected reply, not an AI-generated persona instruction. */
export const savePersonaFromReply = async (sessionId:string, replyId:string) => {
  const raw=getSession(sessionId) ?? await db.loadSession(sessionId)
  if(!raw)throw Error('原会话不在本机；可在记忆库中手动添加原文')
  const session=normalizeSession(raw), answer=session.messages.find(m=>m.id===replyId)
  if(!answer||answer.role!=='assistant'||answer.stopReason==='refusal'||(answer.status!=='done'&&answer.status!=='stopped'))throw Error('找不到原始可用回复')
  const user=session.messages.find(m=>m.id===answer.parentId)
  if(!user||user.role!=='user')throw Error('找不到原始提问')
  if(session.contextExcluded?.includes(user.id))throw Error('此轮已排除，请先确认是否允许记忆使用')
  const text=`【历史原始问答 ${new Date(user.createdAt).toLocaleDateString('zh-CN')}】\n用户：${user.content}\n助手：${getReplyText(answer)}`
  if(text.length>MAX_ENTRY_CHARS)throw Error('原文超过6000字符，请手动挑选代表性片段；未自动截断')
  const libraryId=privateLibraryId(sessionId)
  if(useMemoryLibrary.getState().entries.some(e=>e.libraryId===libraryId&&e.tier==='persona'&&e.text===text))throw Error('该原文已保存在此记忆库')
  saveMemoryEntry(text,'manual',undefined,libraryId,'persona')
}

const getStreamController = (id: string) => {
  const streams = get().streaming
  return Object.hasOwn(streams, id) ? streams[id] : undefined
}

const sameSummary = (a: SessionSummary, b: SessionSummary) =>
  a.title === b.title &&
  a.createdAt === b.createdAt &&
  a.updatedAt === b.updatedAt &&
  !a.pinned === !b.pinned

const sessionAccess = new Map<string, number>()
const unsavedSessions = new Set<string>()
/** 保存失败时保留原件，重试成功后才释放。 */
const pendingFiles = new Map<string, db.StoredFile[]>()
const deletingSessions = new Set<string>()
const deletionTasks = new Set<Promise<boolean>>()
const streamFlushes = new Map<string, () => void>()
let accessSequence = 0
let historyEpoch = 0
let initTask: Promise<void> | undefined
const sessionLoads = new Map<string, { promise: Promise<void> }>()

const touchSession = (id: string) => sessionAccess.set(id, ++accessSequence)

const trimSessionCache = () => {
  const state = get()
  const ids = Object.keys(state.sessionCache)
  if (ids.length <= SESSION_CACHE_LIMIT) {
    return
  }
  const removable = ids
    .filter(
      (id) =>
        id !== state.activeId &&
        !Object.hasOwn(state.streaming, id) &&
        !unsavedSessions.has(id) &&
        !deletingSessions.has(id)
    )
    .sort((a, b) => (sessionAccess.get(a) ?? 0) - (sessionAccess.get(b) ?? 0))
  const evicted = new Set(removable.slice(0, ids.length - SESSION_CACHE_LIMIT))
  for (const id of evicted) {
    sessionAccess.delete(id)
  }
  if (evicted.size > 0) {
    set({
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([id]) => !evicted.has(id))
      ),
    })
  }
}

const updateSession = (id: string, update: (session: Session) => Session) =>
  set((state) => {
    const previous = Object.hasOwn(state.sessionCache, id) ? state.sessionCache[id] : undefined
    if (!previous) {
      return state
    }
    const session = update(previous)
    if (session === previous) {
      return state
    }
    return {
      sessionCache: { ...state.sessionCache, [id]: session },
      sessions: sameSummary(previous, session)
        ? state.sessions
        : sortSessions(
            state.sessions.map((summary) =>
              summary.id === id ? toSessionSummary(session) : summary
            )
          ),
    }
  })

const updateReply = (sessionId: string, reply: AssistantMessage) =>
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.id === reply.id
        ? { ...reply, parentId: message.parentId, selectedChildId: message.selectedChildId }
        : message
    ),
  }))

const persist = (sessionId: string): Promise<void> | undefined => {
  const session = getSession(sessionId)
  if (session) {
    unsavedSessions.add(sessionId)
    if (deletingSessions.has(sessionId)) {
      return undefined
    }
    const epoch = historyEpoch
    const files = pendingFiles.get(sessionId)
    return db
      .saveSession(session, files)
      .then(() => {
        if (epoch !== historyEpoch || !getSession(sessionId)) {
          return
        }
        if (pendingFiles.get(sessionId) === files) {
          pendingFiles.delete(sessionId)
        }
        if (getSession(sessionId) === session) {
          unsavedSessions.delete(sessionId)
          set((state) => ({
            sessionSaveErrors: Object.fromEntries(
              Object.entries(state.sessionSaveErrors).filter(([id]) => id !== sessionId)
            ),
          }))
          trimSessionCache()
        }
      })
      .catch((error: unknown) => {
        db.reportStorageError('save session')(error)
        if (epoch === historyEpoch && getSession(sessionId)) {
          set((state) => ({
            sessionSaveErrors: { ...state.sessionSaveErrors, [sessionId]: true },
          }))
        }
      })
  }
  return undefined
}

export const retrySaveSessions = () => {
  if (!get().importingHistory) {
    unsavedSessions.forEach(persist)
  }
}

/** 离开前先合并尚未绘制的增量；隐藏期间浏览器可能暂停动画帧。 */
export const bindChatPersistence = () => {
  const save = () => {
    if (get().importingHistory) {
      return
    }
    for (const [id, flush] of streamFlushes) {
      flush()
      persist(id)
    }
    for (const id of unsavedSessions) {
      if (!streamFlushes.has(id)) {
        persist(id)
      }
    }
  }
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      save()
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pagehide', save)
  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('pagehide', save)
  }
}

/** 按当前开关创建回复：深度思考对应 thinking，智能搜索控制 deepseek_web_search。 */
const createReply = (): AssistantMessage => {
  const { thinking, search } = useSettings.getState()
  return {
    id: createId(),
    role: 'assistant',
    createdAt: Date.now(),
    model: MODEL,
    thinking,
    search,
    prefix: true,
    status: 'pending',
    blocks: [],
  }
}

/** 仍在生成中的回复（页面关闭或导出时未结束）按「已停止」处理 */
const settleInterrupted = (session: Session): Session => {
  if (
    !session.messages.some(
      (m) => m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
    )
  ) {
    return session
  }
  return {
    ...session,
    messages: session.messages.map((m) =>
      m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
        ? settleReply(m, 'stopped', session.updatedAt)
        : m
    ),
  }
}

export const initChat = (): Promise<void> => {
  if (get().ready) {
    return Promise.resolve()
  }
  if (initTask) {
    return initTask
  }
  const epoch = historyEpoch
  set({ initError: false })
  initTask = (async () => {
    try {
      const summaries = await db.loadSessionSummaries()
      if (epoch === historyEpoch) {
        set({ ready: true, sessions: sortSessions(summaries) })
      }
    } catch (error) {
      if (epoch === historyEpoch) {
        set({ initError: true })
        db.reportStorageError('read local sessions')(error)
      }
    } finally {
      if (epoch === historyEpoch) {
        initTask = undefined
      }
    }
  })()
  return initTask
}

/** 同一会话合并并发读取；切换只改变 activeId，旧请求不会把界面切回去。 */
const ensureSessionLoaded = (id: string): Promise<void> => {
  if (getSession(id)) {
    return Promise.resolve()
  }
  const pending = sessionLoads.get(id)
  if (pending) {
    return pending.promise
  }
  const epoch = historyEpoch
  set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: false } }))
  const load = { promise: Promise.resolve() }
  sessionLoads.set(id, load)
  load.promise = (async () => {
    try {
      const stored = await db.loadSession(id)
      if (epoch !== historyEpoch || sessionLoads.get(id) !== load) {
        return
      }
      const summary = get().sessions.find((session) => session.id === id)
      if (!summary) {
        return
      }
      if (!stored) {
        throw new Error(`Session ${id} is missing from local storage`)
      }
      const settled = settleInterrupted(normalizeSession(stored))
      // 读取期间可能已在列表重命名，保留最新元数据，不能让旧读取覆盖它。
      const session = sameSummary(settled, summary) ? settled : { ...settled, ...summary }
      touchSession(id)
      set((state) => ({ sessionCache: { ...state.sessionCache, [id]: session } }))
      if (session !== stored) {
        persist(id)
      }
      trimSessionCache()
    } catch (error) {
      if (epoch === historyEpoch && sessionLoads.get(id) === load) {
        set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: true } }))
        db.reportStorageError('read session')(error)
      }
    } finally {
      if (sessionLoads.get(id) === load) {
        sessionLoads.delete(id)
      }
    }
  })()
  return load.promise
}

/** 等所有回复的收尾（落盘）完成 */
const waitForIdle = (sessionId?: string) =>
  new Promise<void>((resolve) => {
    const isIdle = (state: ChatState) =>
      sessionId === undefined
        ? Object.keys(state.streaming).length === 0
        : !Object.hasOwn(state.streaming, sessionId)
    if (isIdle(get())) {
      resolve()
      return
    }
    const unsubscribe = useChatStore.subscribe((state) => {
      if (isIdle(state)) {
        unsubscribe()
        resolve()
      }
    })
  })

/**
 * 替换历史对话：先写入暂存，成功后原子替换旧记录；写入为空即删除全部会话与附件。
 * 期间停止生成并禁止修改会话；失败时清除暂存，保留原有记录。
 */
export const replaceHistory = async (write: () => Promise<void>): Promise<number> => {
  if (get().importingHistory) {
    throw new Error('History replacement is already in progress')
  }
  set({ importingHistory: true })
  try {
    for (const controller of Object.values(get().streaming)) {
      controller.abort()
    }
    // 已开始的单条删除先同步到内存，避免本次替换失败后列表残留已被删除的记录。
    await Promise.all(deletionTasks)
    historyEpoch += 1
    initTask = undefined
    sessionLoads.clear()
    await waitForIdle()
    await db.clearStaging()
    let summaries: SessionSummary[]
    try {
      await write()
      summaries = await db.commitStaging()
    } catch (error) {
      await db.clearStaging().catch(db.reportStorageError('clear unfinished history replacement'))
      throw error
    }
    sessionAccess.clear()
    unsavedSessions.clear()
    pendingFiles.clear()
    clearAllDrafts()
    set({
      ready: true,
      initError: false,
      sessions: sortSessions(summaries),
      sessionCache: {},
      sessionLoadErrors: {},
      sessionSaveErrors: {},
      activeId: null,
      // 导入后整套对话换了，旧的未读标记作废
      unread: {},
    })
    saveUnread({})
    return summaries.length
  } finally {
    set({ importingHistory: false })
    retrySaveSessions()
    const { activeId, ready } = get()
    // 替换失败时恢复被取消的详情读取，原有记录继续可用。
    if (activeId !== null) {
      void ensureSessionLoaded(activeId)
    } else if (!ready) {
      void initChat()
    }
  }
}

export const newChat = () => {
  if (!get().importingHistory) {
    set({ activeId: null })
    trimSessionCache()
  }
}

/** 单窗口上下文管理：设置某条用户消息是否排除出下一次请求上下文。 */
export const setContextExcluded = (id: string, userId: string, excluded: boolean) => {
  if (get().importingHistory || deletingSessions.has(id) || get().compacting[id]) {
    return
  }
  const session = getSession(id)
  if (!session) {
    return
  }
  const set = new Set(session.contextExcluded ?? [])
  if (excluded) {
    set.add(userId)
  } else {
    set.delete(userId)
  }
  updateSession(id, (current) => ({ ...current, contextExcluded: [...set] }))
  persist(id)
}

export const setContextExcludedMany = (id: string, userIds: string[], excluded: boolean) => {
  if (get().importingHistory || deletingSessions.has(id) || get().compacting[id]) {
    return
  }
  const session = getSession(id)
  if (!session) {
    return
  }
  const set = new Set(session.contextExcluded ?? [])
  for (const userId of userIds) {
    if (excluded) {
      set.add(userId)
    } else {
      set.delete(userId)
    }
  }
  updateSession(id, (current) => ({ ...current, contextExcluded: [...set] }))
  persist(id)
}

/** 上下文管理：把最早 N 轮压成摘要；传 0 清除。 */
/** 上下文管理：一次把排除名单换成给定的这些（「最近 N 轮」用），只更新、只存一次。 */
export const setContextExcludedExact = (id: string, userIds: string[]) => {
  if (get().importingHistory || deletingSessions.has(id) || get().compacting[id]) {
    return
  }
  if (!getSession(id)) {
    return
  }
  updateSession(id, (current) => ({ ...current, contextExcluded: [...userIds] }))
  persist(id)
}

export const setContextCompress = (id: string, count: number) => {
  if (get().importingHistory || deletingSessions.has(id) || getStreamController(id) || !getSession(id)) return
  const current=getSession(id)!
  const visible=getVisibleMessages(current)
  const auto=validCompaction(current,visible)
  const excluded=new Set(current.contextExcluded ?? [])
  const selected=getContextRounds(withoutCompacted(visible,auto)).filter(r=>!excluded.has(r[0].id)&&canCompactRound(r,current)).slice(0,Math.max(0,Math.floor(count)))
  const n=selected.length
  updateSession(id, current => ({ ...current, contextCompress:n, safeManualRequested:n>0, manualPendingV12:n>0,
    manualTargetIds:selected.map(r=>r[0].id),manualTargetReplyIds:selected.map(r=>r[1].id),
    ...(n===0 ? {manualCompaction:undefined, ...(current.manualCompaction ? {compactionVersions:appendCompactionVersion(current,'撤销手动压缩前')} : {})} : {}) }))
  persist(id)
}
export const setCompactionProtected = (id:string,userId:string,protectedRound:boolean) => {
  if (get().importingHistory || deletingSessions.has(id) || getStreamController(id) || !getSession(id)) return
  updateSession(id,current=>{
    const ids=new Set(current.compactionProtectedIds ?? [])
    if(protectedRound) ids.add(userId); else ids.delete(userId)
    return {...current,compactionProtectedIds:[...ids]}
  })
  persist(id)
}
/** 只在会话仍存在且摘要能校验、成功落盘后使用；失败时不发送缩减后的历史。 */
export const setCompactionRecallEnabled = (id:string,enabled:boolean) => {
  if(get().importingHistory || deletingSessions.has(id) || getStreamController(id) || !getSession(id))return
  updateSession(id,s=>({...s,compactionRecallEnabled:enabled}));persist(id)
}
export const setCompactionProfile = (id:string, profile:'detail'|'balanced') => {
  if(get().importingHistory || deletingSessions.has(id) || getStreamController(id) || !getSession(id))return
  updateSession(id,s=>({...s,compactionProfile:profile}));persist(id)
}
export const setCompactionPaused = (id:string, paused:boolean) => {
  if(get().importingHistory || deletingSessions.has(id) || getStreamController(id) || !getSession(id))return
  updateSession(id,s=>({...s,compactionPaused:paused}));persist(id)
}
/** Only compression metadata changes. The version is checked against the current visible branch. */
export const restoreCompression = async (id:string, action:{kind:'version';index:number}|{kind:'all'}|{kind:'manual'}|{kind:'block';source:'auto'|'manual';index:number}) => {
  const session=getSession(id)
  if(get().importingHistory || deletingSessions.has(id) || getStreamController(id) || !session)throw new Error('请先结束当前生成或导入任务')
  const history=getVisibleMessages(session)
  const next=action.kind==='version'?rollbackCompactionVersion(session,action.index,history):action.kind==='all'?restoreAllCompaction(session,history):action.kind==='manual'?{...applyCompactionVersion(session,{createdAt:Date.now(),label:'恢复手动原文',auto:session.compaction},history),compactionVersions:appendCompactionVersion(session,'恢复手动原文前')}:restoreCompactionBlock(session,action.source,action.index,history)
  const previousFields=compressionFields(session)
  const priorReview=session.reviewJobV131
  const restoredIds=new Set([...(next.compaction?.msgIds??[]),...(next.manualCompaction?.msgIds??[])])
  const review=priorReview?{...priorReview,groups:priorReview.groups.map(g=>(action.kind==='all'&&g.eligible||g.state==='applied'&&g.refs.some(r=>!restoredIds.has(r.userId)))?{...g,state:'kept' as const,reason:'已恢复原文'}:g)}:undefined
  updateSession(id,s=>({...s,...compressionFields(next),reviewJobV131:review}))
  await persist(id)
  if(get().sessionSaveErrors[id] || !getSession(id)) {
    updateSession(id,s=>({...s,...previousFields,reviewJobV131:priorReview}))
    throw new Error('回退保存失败，请检查本地存储空间')
  }
}
/** V13.1 review task is a local session task, not a chat reply. Same lock as streaming protects deletion/import. */
const reviewTaskAllowed=(id:string)=>!get().importingHistory&&!deletingSessions.has(id)&&!!getSession(id)&&memoryPreference(useMemoryLibrary.getState(),id).injection!=='pure'
const requireReviewIdle=(id:string)=>{
  if(!reviewTaskAllowed(id)||getStreamController(id))throw new Error('请先结束生成或退出纯净模式')
  return getSession(id)!
}
const updateReviewJob=async(id:string,job:ReviewJob|undefined)=>{
  if(!getSession(id)||get().importingHistory||deletingSessions.has(id))throw new Error('会话已变化')
  updateSession(id,s=>({...s,reviewJobV131:job}))
  await persist(id)
  if(!getSession(id)||get().sessionSaveErrors[id])throw new Error('本地保存失败，请检查存储空间')
}
export const setReviewModeV131=(id:string,mode:ReviewMode)=>{
  if(!reviewTaskAllowed(id)||getStreamController(id))return
  updateSession(id,s=>({...s,reviewModeV131:mode}));persist(id)
}
export const prepareReviewV131=async(id:string,count:number)=>{
  const s=requireReviewIdle(id)
  if(s.reviewJobV131)throw new Error('请先清除上次审核任务')
  const job=makeReviewJob(s,getVisibleMessages(s),count)
  if(!job.groups.length)throw new Error('没有可预审的问答')
  await updateReviewJob(id,job)
}
export const discardReviewV131=async(id:string)=>{requireReviewIdle(id);await updateReviewJob(id,undefined)}
export const chooseReviewV131=async(id:string,groupId:string,on:boolean)=>{
  const s=requireReviewIdle(id),job=s.reviewJobV131
  if(!job)return
  await updateReviewJob(id,{...job,groups:job.groups.map(g=>g.id===groupId?chooseReviewGroup(g,on):g)})
}
export const chooseAllReviewV131=async(id:string,on:boolean)=>{
  const s=requireReviewIdle(id),job=s.reviewJobV131
  if(!job)return
  await updateReviewJob(id,{...job,groups:job.groups.map(g=>chooseReviewGroup(g,on))})
}
export const splitReviewV131=async(id:string,groupId:string)=>{
  const s=requireReviewIdle(id),job=s.reviewJobV131,group=job?.groups.find(g=>g.id===groupId)
  if(!job||!group)throw new Error('没有待拆分档案')
  const rounds=eligibleReviewRounds(group,s,getVisibleMessages(s))
  if(!rounds)throw new Error('原文或权限已变化')
  await updateReviewJob(id,splitReviewGroup(job,group,rounds))
}
export const protectReviewV131=async(id:string,groupId:string)=>{
  const s=requireReviewIdle(id),job=s.reviewJobV131,group=job?.groups.find(g=>g.id===groupId)
  if(!job||!group||!eligibleReviewRounds(group,s,getVisibleMessages(s)))throw new Error('原文或权限已变化')
  const protectedIds=[...new Set([...(s.compactionProtectedIds??[]),...group.refs.map(r=>r.userId)])]
  updateSession(id,current=>({...current,compactionProtectedIds:protectedIds,reviewJobV131:{...job,groups:job.groups.map(g=>g.id===groupId?{...g,state:'kept' as const,eligible:false,reason:'原文保护'}:g)}}))
  await persist(id)
  if(!getSession(id)||get().sessionSaveErrors[id])throw new Error('保护设置保存失败')
}
export const editReviewV131=async(id:string,groupId:string,text:string)=>{
  const s=requireReviewIdle(id),job=s.reviewJobV131,group=job?.groups.find(g=>g.id===groupId)
  if(!job||!group||!['draft','accepted','kept','failed'].includes(group.state))throw new Error('档案不可编辑')
  const rounds=eligibleReviewRounds(group,s,getVisibleMessages(s))
  if(!rounds)throw new Error('原文或权限已变化')
  const issue=reviewTextIssue(text,rounds,job.profile)
  await updateReviewJob(id,{...job,groups:job.groups.map(g=>g.id===groupId?{...g,state:'draft',draft:text,issue,reason:issue,interrupted:false}:g)})
}
export const setAllReviewLibraryV14=async(id:string,libraryId:string)=>{
 const current=requireReviewIdle(id),job=current.reviewJobV131;if(!job)throw Error('没有审核任务')
 if(libraryId.startsWith('private:')&&libraryId!==privateLibraryId(id))throw Error('目标库无权限')
 await updateReviewJob(id,{...job,groups:job.groups.map(g=>g.state==='applied'?g:{...g,libraryId,state:g.state==='accepted'?'draft':g.state})})
}
export const saveReviewOnlyV14=async(id:string,groupId:string)=>reviewWithLock(id,async controller=>{
 const current=getSession(id)!,job=current.reviewJobV131,g=job?.groups.find(x=>x.id===groupId)
 if(!job||!g||!g.draft?.trim()||g.interrupted||g.state==='applied'||!eligibleReviewRounds(g,current,getVisibleMessages(current)))throw Error('候选或原文不可用')
 const key=`${job.id}:${g.id}`;saveReviewedMemories(id,[{id:'v14:'+key,libraryId:g.libraryId??privateLibraryId(id),text:g.draft,meta:{...(g.meta??{importance:'B'}),origin:{sessionId:id,key}}}]);await flushVault();controller.signal.throwIfAborted()
 await updateReviewJob(id,{...job,groups:job.groups.map(x=>x.id===groupId?{...x,state:'kept',reason:'仅入库，原文保留'}:x)})
})
export const setReviewMetaV14=async(id:string,groupId:string,meta:MemoryMeta,libraryId:string)=>{
 const current=requireReviewIdle(id),job=current.reviewJobV131,group=job?.groups.find(g=>g.id===groupId)
 if(!job||!group||group.state==='applied')throw Error('档案不可编辑')
 if(libraryId.startsWith('private:')&&libraryId!==privateLibraryId(id))throw Error('目标库无权限')
 await updateReviewJob(id,{...job,groups:job.groups.map(g=>g.id===groupId?{...g,meta,libraryId,state:g.state==='accepted'?'draft':g.state}:g)})
}
export const decideReviewV131=async(id:string,groupId:string,decision:'accepted'|'kept'|'queued')=>{
  const s=requireReviewIdle(id),job=s.reviewJobV131,group=job?.groups.find(g=>g.id===groupId)
  if(!job||!group||!group.eligible||group.state==='applied')throw new Error('档案不可操作')
  if(decision==='accepted'){
    const rounds=eligibleReviewRounds(group,s,getVisibleMessages(s))
    if(!['draft','accepted','kept'].includes(group.state)||!rounds||!group.draft||group.interrupted)throw new Error('需要完整且有效的候选摘要')
    const issue=reviewTextIssue(group.draft,rounds,job.profile);if(issue)throw new Error(issue)
  }
  await updateReviewJob(id,{...job,groups:job.groups.map(g=>g.id===groupId?{...g,state:decision,reason:decision==='kept'?'用户保留原文':undefined}:g)})
}
const reviewProgressV131=(id:string,progress:ReviewProgress|undefined)=>set(state=>({reviewProgressV131:{...state.reviewProgressV131,[id]:progress}}))
const runSessionReviewV131=async(id:string,job:ReviewJob,controller:AbortController,historyOverride?:Message[])=>{
  const key=useSettings.getState().apiKey??''
  if(!key.trim())throw new Error('请先设置 API Key')
  set(state=>({compacting:{...state.compacting,[id]:true}}))
  try{
    return await runReviewGroups(job,controller.signal,{
      resolve:g=>{const current=getSession(id);return current&&reviewTaskAllowed(id)&&eligibleReviewRounds(g,current,getVisibleMessages(current))?eligibleReviewRounds(g,current,historyOverride??getVisibleMessages(current)):undefined},
      generate:(_g,rounds,take,progress)=>generateReviewText(key,rounds,job.profile,id,controller.signal,take,progress),
      save:next=>updateReviewJob(id,next),progress:p=>reviewProgressV131(id,p),
    })
  }finally{set(state=>({compacting:{...state.compacting,[id]:false}}));reviewProgressV131(id,undefined)}
}
const applyReviewedV131=async(id:string,job:ReviewJob,signal:AbortSignal,historyOverride?:Message[])=>{
  signal.throwIfAborted()
  const current=getSession(id)
  if(!current||!reviewTaskAllowed(id)||get().sessionSaveErrors[id]||current.reviewJobV131?.id!==job.id)throw new Error('审核任务已变化')
  const history=historyOverride??getVisibleMessages(current)
  // Revalidate against the *current* branch as well as the request's history before touching metadata.
  const {blocks,groupIds}=acceptedReviewBlocks(job,current,history)
  if(!blocks.length)return 0
  const visible=getVisibleMessages(current)
  acceptedReviewBlocks(job,current,visible,new Set(groupIds))
  const oldAuto=validCompaction(current,visible),oldManual=validManualCompaction(current,withoutCompacted(visible,oldAuto))
  const field=job.source==='auto'&&useSettings.getState().autoCompact?'compaction':'manualCompaction'
  const next=mergeReviewBlocks(field==='compaction'?oldAuto:oldManual,blocks,visible)
  // Compare fully assembled dry-run bodies before saving; future queries/recall may differ.
  const prospective={...current,[field]:next,...(field==='manualCompaction'?{contextCompress:next?.msgIds.length??0,safeManualRequested:!!next?.msgIds.length,manualTargetIds:next?.msgIds??[],manualTargetReplyIds:next?.blocks?.flatMap(b=>b.replyIds)??[]}: {})}
  const q:UserMessage={id:'v14-preview',role:'user',content:'',files:[],createdAt:Date.now()}
  const a=previewContextRequest(current,q,MODEL,undefined,undefined,history),b=previewContextRequest(prospective,q,MODEL,undefined,undefined,history)
  if(measureRequest(b.body,b.parts).raw>=measureRequest(a.body,a.parts).raw)throw Error('组装后预计无净节省，原文保留')
  // Write the selected library first; vault must actually finish. If session save fails,
  // original remains, saved memory is retained and retry is idempotent.
  saveReviewedMemories(id,blocks.map((block,i)=>{const g=job.groups.find(x=>x.id===groupIds[i])!;const key=block.memoryKey!;return {id:'v14:'+key,libraryId:g.libraryId??privateLibraryId(id),text:block.text,meta:{...(g.meta??{importance:'B' as const}),origin:{sessionId:id,key},from:block.event?.from,to:block.event?.to}}}))
  await flushVault()
  signal.throwIfAborted()
  if(!reviewTaskAllowed(id)||getSession(id)!==current)throw Error('会话已变化；记忆已保存，原文未压缩')
  const previous=compressionFields(current),priorJob=current.reviewJobV131
  const applied={...job,groups:job.groups.map(g=>groupIds.includes(g.id)?{...g,state:'applied' as const}:g)}
  const counts=reviewCounts(applied)
  updateSession(id,s=>({...s,[field]:next,reviewJobV131:applied,manualPendingV12:false,
    ...(field==='manualCompaction'?{contextCompress:next?.msgIds.length??0,safeManualRequested:!!next?.msgIds.length,manualTargetIds:next?.msgIds??[],manualTargetReplyIds:next?.blocks?.flatMap(b=>b.replyIds)??[]}:{}),
    compactionNotice:{at:Date.now(),saved:counts.applied,kept:counts.kept,failed:counts.failed,deferred:counts.queued+counts.running+counts.draft+counts.accepted,calls:applied.calls,reasons:[]},
    compactionVersions:appendCompactionVersion(s,'人工审核前')}))
  await persist(id)
  if(!getSession(id)||get().sessionSaveErrors[id]){
    updateSession(id,s=>({...s,...previous,reviewJobV131:priorJob}));throw new Error('记忆已保存，但压缩状态保存失败；原文保留，可重试')
  }
  return blocks.reduce((n,b)=>n+b.msgIds.length,0)
}
const reviewWithLock=async<T,>(id:string,action:(controller:AbortController)=>Promise<T>)=>{
  requireReviewIdle(id)
  const controller=new AbortController()
  set(state=>({streaming:{...state.streaming,[id]:controller}}))
  try{return await action(controller)}finally{
    set(state=>({streaming:Object.fromEntries(Object.entries(state.streaming).filter(([sid,c])=>sid!==id||c!==controller))}));trimSessionCache()
  }
}

export const useInterProgress=create<Record<string,InterProgress>>(()=>({}))
export const stopInter=(id:string)=>{
  if(useInterProgress.getState()[id]?.status==='running')getStreamController(id)?.abort()
}

const commitInter=async(s:Session,next:Compaction,signal:AbortSignal)=>{
  signal.throwIfAborted()
  const id=s.id
  if(!reviewTaskAllowed(id)||getSession(id)!==s||get().sessionSaveErrors[id])throw Error('会话已变化或尚未保存，请重试')
  const fields=compressionFields(s)
  updateSession(id,v=>({...v,compaction:next,compactionVersions:appendCompactionVersion(v,'Inter 变更前')}))
  try{
    await persist(id)
    if(!getSession(id)||get().sessionSaveErrors[id])throw Error('压缩保存失败，已恢复原配置')
  }catch(e){
    if(getSession(id)?.compaction===next)updateSession(id,v=>({...v,...fields}))
    throw e
  }
}
const estimateInter=(s:Session,q:UserMessage,h:Message[])=>{
  const preview=previewContextRequest(s,q,MODEL,undefined,undefined,h)
  return measureRequest(preview.body,preview.parts).raw
}
const interQuestion=(id:string):UserMessage=>{
  const draft=getDraft(id)
  return {id:'inter-preview',role:'user',createdAt:Date.now(),content:draft.text,files:draft.attachments.map(a=>({id:a.id,serverId:'preview:'+a.id,name:a.file.name,size:a.file.size,mimeType:a.file.type,isImage:a.isImage}))}
}
export const interAvailable=(s:Session,h:Message[])=>{
  const auto=validCompaction(s,h),rest=withoutCompacted(h,auto)
  const manual=validManualCompaction(s,rest)
  const excluded=new Set(s.contextExcluded??[])
  return getContextRounds(withoutCompacted(rest,manual)).filter(([u])=>!excluded.has(u.id)).slice(0,-4).filter(r=>canInterRound(r,s))
}
async function runInter(s:Session,h:Message[],q:UserMessage,controller:AbortController,count?:number){
  const id=s.id,signal=controller.signal
  const report=(p:InterProgress)=>useInterProgress.setState({[id]:p})
  try{
    const key=useSettings.getState().apiKey
    if(!key)throw Error('请先设置 API Key')
    const pref=memoryPreference(useMemoryLibrary.getState(),id)
    if(pref.readSummary===false||pref.injection==='pure')throw Error('请先启用摘要读取')
    if(s.reviewJobV131?.groups.some(g=>['queued','running','draft','accepted','failed'].includes(g.state)))throw Error('请先处理未完成的 Pro 审核')
    const old=validCompaction(s,h)
    const available=interAvailable(s,h)
    const before=estimateInter(s,q,h)
    if(count!==undefined&&(!Number.isSafeInteger(count)||count<10||count>available.length))throw Error('可选 10 至 '+available.length+' 轮')
    let n=count??0,remaining=before
    if(count===undefined)while(n<available.length&&(n<10||remaining>300000))remaining-=compactionRoundTokens(available[n++])
    const rounds=available.slice(0,n)
    const next=await summarizeRounds(key,old,rounds,signal,report)
    const fresh=next.text.slice(old?.text.length??0).replace(/^\n/,'')
    const block:CompactionBlock={inter:true,text:fresh,msgIds:rounds.map(r=>r[0].id),replyIds:rounds.map(r=>r[1].id),sourceMarks:rounds.map(compactionSourceMark),createdAt:next.createdAt,coveredTokens:next.coveredTokens-(old?.coveredTokens??0)}
    next.blocks=[...(old?.blocks??[]),block]
    const after=estimateInter({...s,compaction:next},q,h)
    verifyRequest(before,after,count===undefined?getCompactionTrigger():Infinity)
    if(next.interStats)Object.assign(next.interStats,{requestBefore:before,requestAfter:after})
    if(JSON.stringify(pref)!==JSON.stringify(memoryPreference(useMemoryLibrary.getState(),id))||(count===undefined&&!useSettings.getState().autoCompact))throw Error('设置已变化，请重试')
    report({percent:95,status:'running',detail:'正在保存'})
    await commitInter(s,next,signal)
    report({percent:100,status:'success',detail:'已压缩 '+n+' 轮，跳过 '+next.interStats?.skipped+' 轮 · 预计 '+before+' → '+after+' tokens'})
  }catch(e){report({percent:0,status:'failed',detail:signal.aborted?'已取消':e instanceof Error?e.message:'压缩失败'});throw e}
}
export const manualInter=(id:string,n:number)=>reviewWithLock(id,controller=>{
  const s=getSession(id)!
  return runInter(s,getVisibleMessages(s),interQuestion(id),controller,n)
})
export const editInter=(id:string,expected:Compaction,index:number,text:string)=>reviewWithLock(id,async controller=>{
  const s=getSession(id)!,h=getVisibleMessages(s),q=interQuestion(id)
  const block=expected.blocks?.[index]
  if(!block?.inter||s.compaction!==expected||validCompaction(s,h)!==expected)throw Error('摘要或分支已变化，请检查有效版本')
  if(text===block.text)return
  if(!text.trim())throw Error('如需清除摘要，请使用恢复原文')
  const blocks=expected.blocks!.map((b,i)=>i===index?{...b,text}:b)
  const next={...expected,blocks,text:blocks.map(b=>b.text).filter(Boolean).join('\n'),editedAt:Date.now()}
  if(estimateInter({...s,compaction:next},q,h)>=getCompactionTrigger())throw Error('修改后超出触发线，请精简摘要')
  await commitInter(s,next,controller.signal)
})

export const startReviewV131=async(id:string)=>reviewWithLock(id,async controller=>{
  const s=getSession(id)!,job=s.reviewJobV131
  if(!job)throw new Error('请先预审范围')
  // A manually resumed job never auto-applies, even if it was originally triggered by auto mode.
  await runSessionReviewV131(id,{...job,mode:'manual'},controller)
})
export const stopReviewV131=(id:string)=>{if(get().compacting[id])getStreamController(id)?.abort()}
export const applyReviewV131=async(id:string)=>reviewWithLock(id,async controller=>{
  const job=getSession(id)?.reviewJobV131
  if(!job)throw new Error('没有待审核档案')
  return await applyReviewedV131(id,job,controller.signal)
})

/** 上下文管理：开关自动压缩，可同时设置 token 水位。 */
export const setContextAutoCompress = (id: string, enabled: boolean, budget?: number) => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return
  }
  if (!getSession(id)) {
    return
  }
  updateSession(id, (current) => ({
    ...current,
    contextAutoCompress: enabled,
    ...(budget !== undefined ? { contextBudget: Math.max(1000, Math.floor(budget)) } : {}),
  }))
  persist(id)
}

const makeSummaryBlock = (
  rounds: [UserMessage, AssistantMessage][]
): SummaryBlock | null => {
  const text = buildSummary(rounds)
  if (!text || !rounds.length) {
    return null
  }
  return {
    id: `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    from: rounds[0][0].createdAt,
    to: rounds[rounds.length - 1][0].createdAt,
    text,
    msgIds: rounds.map(([user]) => user.id),
    createdAt: Date.now(),
  }
}

/** 把超出近期窗口、尚未摘要的日常轮次压成滚动摘要块；幂等，可在每次请求前后调用。 */
/** 清掉手动覆盖与旧块，按当前历史重新生成一块摘要。 */
export const resummarizeSession = (sessionId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session) {
    return
  }
  const rounds = getContextRounds(getVisibleMessages(session))
  const older = rounds
    .filter(([user, reply]) => !isCoreRound(user, reply))
    .slice(0, -RECENT_ROUNDS)
  const block = makeSummaryBlock(older)
  updateSession(sessionId, (current) => ({
    ...current,
    summaryBlocks: block ? [block] : [],
    summaryOverride: undefined,
  }))
  persist(sessionId)
}

/** 手动覆盖自动摘要；传空字符串恢复自动摘要。 */
export const setSummaryOverride = (sessionId: string, text: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  updateSession(sessionId, (current) => ({
    ...current,
    summaryOverride: text.trim() || undefined,
  }))
  persist(sessionId)
}

let jumpNonce = 0

/** 打开会话并定位到某条消息（来自历史搜索）；messageId 为空时只打开会话。 */
export const openSessionAt = (id: string, messageId: string | null) => {
  set({ jumpTarget: messageId ? { sessionId: id, messageId, nonce: ++jumpNonce } : null })
  selectSession(id)
}

/** 收藏可以定位到非当前分支的具体回复版本。 */
export const openFavoriteAt = async (id: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(id) || getStreamController(id)) throw new Error('会话正在生成或处理数据，请稍后跳转')
  if (!get().sessions.some(s => s.id === id)) throw new Error('原会话已不存在，仍可查看收藏快照')
  selectSession(id)
  await ensureSessionLoaded(id)
  const session = getSession(id)
  if (!session || getStreamController(id) || get().importingHistory || deletingSessions.has(id)) throw new Error('暂时无法打开原会话')
  const next = revealMessage(session, messageId)
  if (!next) throw new Error('原回复已删除或导入后 ID 变化，仍可查看收藏快照')
  updateSession(id, () => next)
  persist(id)
  openSessionAt(id, messageId)
}

/** 对话列表定位完成（或放弃）后清掉 */
export const consumeJumpTarget = (nonce: number) => {
  if (get().jumpTarget?.nonce === nonce) {
    set({ jumpTarget: null })
  }
}

export const selectSession = (id: string) => {
  if (!get().importingHistory && get().sessions.some((session) => session.id === id)) {
    setUnread(id, false)
    touchSession(id)
    set({ activeId: id })
    void ensureSessionLoaded(id)
    trimSessionCache()
  }
}

export const renameSession = (id: string, title: string) => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return
  }
  const controller = getStreamController(id)
  if (controller) {
    titleRequests.delete(controller)
  }
  if (getSession(id)) {
    updateSession(id, (session) => ({ ...session, title }))
    persist(id)
  } else {
    set((state) => ({
      sessions: state.sessions.map((session) =>
        session.id === id ? { ...session, title } : session
      ),
    }))
    void db.renameSession(id, title).catch(db.reportStorageError('rename session'))
  }
}

/**
 * 删除会话；本地原件仅在没有其他会话引用时清理。远端文件不删：导入、编辑、重新生成都会复用同一个附件，
 * 同一服务端文件可能被多个会话引用，不维护引用计数。
 */
export const removeSession = (id: string): Promise<boolean> => {
  const task = removeSessionData(id).finally(() => deletionTasks.delete(task))
  deletionTasks.add(task)
  return task
}

const removeSessionData = async (id: string): Promise<boolean> => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return false
  }
  const epoch = historyEpoch
  deletingSessions.add(id)
  try {
    getStreamController(id)?.abort()
    // 等本会话的流收尾，避免删除之后又被收尾保存写回来。
    await waitForIdle(id)
    if (epoch !== historyEpoch) {
      return false
    }
    await db.deleteSession(id)
    if (epoch !== historyEpoch) {
      return true
    }
    sessionLoads.delete(id)
    sessionAccess.delete(id)
    unsavedSessions.delete(id)
    pendingFiles.delete(id)
    clearDraft(id)
    setUnread(id, false)
    set((state) => ({
      sessions: state.sessions.filter((session) => session.id !== id),
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([key]) => key !== id)
      ),
      sessionLoadErrors: Object.fromEntries(
        Object.entries(state.sessionLoadErrors).filter(([key]) => key !== id)
      ),
      sessionSaveErrors: Object.fromEntries(
        Object.entries(state.sessionSaveErrors).filter(([key]) => key !== id)
      ),
      activeId: state.activeId === id ? null : state.activeId,
    }))
    return true
  } catch (error) {
    db.reportStorageError('delete session')(error)
    return false
  } finally {
    deletingSessions.delete(id)
    // 删除失败时保留会话，并保存停止生成后的最新状态。
    if (getSession(id)) {
      if (get().importingHistory) {
        unsavedSessions.add(id)
      } else {
        persist(id)
      }
    }
  }
}

/**
 * 按轮删除当前路径上的若干轮对话（提问 + 全部回答版本）。生成中不可删。
 * 上下文管理（排除、压缩、摘要）同步更新；保存后清理不再被引用的附件原件。
 */
export const deleteRounds = (sessionId: string, userIds: readonly string[]): boolean => {
  if (get().importingHistory || deletingSessions.has(sessionId) || getStreamController(sessionId)) {
    return false
  }
  const session = getSession(sessionId)
  if (!session || userIds.length === 0) {
    return false
  }
  const { session: next, removedIds, fileIds } = deleteRoundsFromSession(session, userIds)
  if (!removedIds.size) {
    return false
  }
  updateSession(sessionId, () => next)
  set((state) => {
    if (!state.contextDebug[sessionId]) {
      return state
    }
    return {
      contextDebug: Object.fromEntries(
        Object.entries(state.contextDebug).filter(([id]) => id !== sessionId)
      ),
    }
  })
  const saved = persist(sessionId)
  if (saved && fileIds.size) {
    void saved
      .then(() => db.deleteUnreferencedFiles(fileIds))
      .catch(db.reportStorageError('delete files'))
  }
  return true
}

export const stopReply = (sessionId: string) => getStreamController(sessionId)?.abort()

/**
 * 提交指定会话的最新草稿；null 表示新建会话。
 * 同步接收成功才清空草稿，附件原件由会话接管；保存失败仍通过保存入口重试。
 */
export const sendMessage = (targetSessionId: string | null) => {
  if (get().importingHistory || !get().ready) {
    return false
  }
  const prepared = prepareDraftMessage(getDraft(targetSessionId), useUploads.getState().tasks)
  if (!prepared) {
    return false
  }
  const { text, files } = prepared
  const now = Date.now()
  let sessionId = targetSessionId
  if (
    sessionId !== null &&
    (deletingSessions.has(sessionId) || getStreamController(sessionId) || !getSession(sessionId))
  ) {
    return false
  }
  if (sessionId === null) {
    const session: Session = {
      id: createId(),
      title: '',
      createdAt: now,
      updatedAt: now,
      messages: [],
      rootMessageId: null,
    }
    sessionId = session.id
    touchSession(session.id)
    set((state) => ({
      sessions: [toSessionSummary(session), ...state.sessions],
      sessionCache: { ...state.sessionCache, [session.id]: session },
      activeId: session.id,
    }))
  }
  const current = getSession(sessionId)
  if (!current) {
    return false
  }
  const history = getVisibleMessages(current)
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: files.map(({ id, serverId, name, size, isImage, mimeType }) => ({
      id,
      serverId,
      name,
      size,
      isImage,
      mimeType,
    })),
    createdAt: now,
  }
  const reply = createReply()
  updateSession(sessionId, (session) => ({
    ...appendBranch(session, history.at(-1)?.id ?? null, [question, reply]),
    updatedAt: now,
  }))
  if (files.length > 0) {
    pendingFiles.set(sessionId, [
      ...(pendingFiles.get(sessionId) ?? []),
      ...files.map(({ id, blob }) => ({ id, blob })),
    ])
  }
  persist(sessionId)
  clearSentDraft(targetSessionId)
  void streamReply(sessionId, reply, { history, question })
  return true
}

/** 重新生成当前路径上的回答：在原问题下新增版本，不覆盖旧回答和后续对话。 */
export const regenerateReply = (sessionId: string, messageId?: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index =
    messageId === undefined ? path.length - 1 : path.findIndex((m) => m.id === messageId)
  const question = path[index - 1]
  if (question?.role !== 'user' || path[index]?.role !== 'assistant') {
    return
  }
  const history = path.slice(0, index - 1)
  const reply = createReply()
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, question.id, [reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history, question })
}

/** 编辑提问后新增同父版本，保留原文件；旧问题的所有回答与后续对话仍可切回。 */
export const editMessage = (sessionId: string, messageId: string, content: string): boolean => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return false
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return false
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const previous = path[index]
  const text = content.trim()
  if (previous?.role !== 'user' || (!text && previous.files.length === 0)) {
    return false
  }
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: previous.files,
    createdAt: Date.now(),
  }
  const reply = createReply()
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, path[index - 1]?.id ?? null, [question, reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, index), question })
  return true
}

export const selectMessageVersion = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  if (getStreamController(sessionId)) {
    return
  }
  updateSession(sessionId, (session) => selectVersion(session, messageId))
  persist(sessionId)
}

/** 继续最后一条未完成的回答：保留原消息与开关，仅将新流的内容追加到原块之后。 */
export const continueReply = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const question = path.at(-2)
  const previous = path.at(-1)
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.id !== messageId ||
    !canContinueReply(previous)
  ) {
    return
  }
  const { thinking, search } = useSettings.getState()
  const reply: AssistantMessage = {
    ...previous,
    // 未记录请求配置的回复，续写时使用默认模型和当前开关。
    model: previous.model ?? MODEL,
    thinking: previous.thinking ?? thinking,
    search: previous.search ?? search,
    status: 'pending',
    stopReason: undefined,
    stopDetails: undefined,
    error: undefined,
  }
  updateReply(sessionId, reply)
  updateSession(sessionId, (s) => ({ ...s, updatedAt: Date.now() }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, -2), question, prefix: previous })
}

/** 附件补传失败后重试：保留原回答位置，重新补传并请求 */
export const retryUpload = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const question = path[index - 1]
  const previous = path[index]
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.error?.kind !== 'upload'
  ) {
    return
  }
  const reply: AssistantMessage = { ...previous, status: 'pending', error: undefined }
  updateReply(sessionId, reply)
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, index - 1), question })
}

type Request = { history: Message[]; question: UserMessage; prefix?: AssistantMessage }

/** 把补传得到的 serverId 写回会话里所有引用同一附件的消息（编辑、重新生成会共用附件） */
const saveServerIds = (sessionId: string, serverIds: Map<string, string>) => {
  if (serverIds.size === 0) {
    return
  }
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.role === 'user' && message.files.some((file) => serverIds.has(file.id))
        ? {
            ...message,
            files: message.files.map((file) =>
              serverIds.has(file.id) ? { ...file, serverId: serverIds.get(file.id) ?? null } : file
            ),
          }
        : message
    ),
  }))
  persist(sessionId)
}

/**
 * 附件的服务端 id：已有直接用；正在上传的等待同一任务；否则读取本地原件补传。
 * 本地也没有原件（导入的文档附件只有元数据）时返回 null，该附件只展示、不进入请求。
 */
const ensureServerId = async (apiKey: string, file: FileAttachment): Promise<string | null> => {
  if (file.serverId) {
    return file.serverId
  }
  const task = useUploads.getState().tasks[file.id]
  if (task?.status === 'done') {
    return task.serverId
  }
  if (file.unsupported) {
    return null
  }
  const blob = await db.loadFile(file.id)
  if (!blob) {
    return null
  }
  return uploadAttachment(apiKey, file.id, blob, file.name, file.isImage)
}

/**
 * 把附件标成「模型不支持的图片」：之后只在界面展示，请求里换成一句文字说明。
 * 返回是否真的标了新的附件。
 */
const markUnsupportedImages = (
  sessionId: string,
  match: (file: FileAttachment) => boolean
): boolean => {
  const session = getSession(sessionId)
  if (!session) {
    return false
  }
  let marked = false
  const messages = session.messages.map((message) => {
    if (message.role !== 'user' || !message.files.some((file) => !file.unsupported && match(file))) {
      return message
    }
    marked = true
    return {
      ...message,
      files: message.files.map((file) =>
        !file.unsupported && match(file) ? { ...file, unsupported: true } : file
      ),
    }
  })
  if (marked) {
    updateSession(sessionId, (current) => ({ ...current, messages }))
    persist(sessionId)
  }
  return marked
}

const UNSUPPORTED_IMAGE = /unsupported image/i

/**
 * 服务端拒绝了某张图（「messages.N.content.M: You have uploaded an unsupported image」）：
 * 按报错里的位置找到那张图的 file_id，标记后重发；位置对不上时把这次请求里的图全部标掉，
 * 免得这段对话之后每一轮都发不出去。
 */
const dropRejectedImage = (
  sessionId: string,
  sent: CreateMessageRequest['messages'],
  error: unknown
): boolean => {
  if (!(error instanceof ApiError) || !UNSUPPORTED_IMAGE.test(error.message)) {
    return false
  }
  const position = /messages\.(\d+)\.content\.(\d+)/.exec(error.message)
  const content = position ? sent[Number(position[1])]?.content : undefined
  const block = Array.isArray(content) ? content[Number(position?.[2])] : undefined
  const fileId =
    block && block.type === 'image' && 'source' in block && block.source.type === 'file'
      ? block.source.file_id
      : null
  if (fileId) {
    return markUnsupportedImages(sessionId, (file) => file.serverId === fileId)
  }
  const sentIds = new Set<string>()
  for (const message of sent) {
    if (Array.isArray(message.content)) {
      for (const item of message.content) {
        if (item.type === 'image' && 'source' in item && item.source.type === 'file') {
          sentIds.add(item.source.file_id)
        }
      }
    }
  }
  return markUnsupportedImages(
    sessionId,
    (file) => file.isImage && file.serverId !== null && sentIds.has(file.serverId)
  )
}

const TOO_LARGE_IMAGE = /image is too large|must each be at most \d+ pixels/i

/** 报错位置对应的那张图的 file_id；对不上时返回请求里所有图片的 file_id */
const rejectedImageIds = (sent: CreateMessageRequest['messages'], message: string): Set<string> => {
  const position = /messages\.(\d+)\.content\.(\d+)/.exec(message)
  const content = position ? sent[Number(position[1])]?.content : undefined
  const block = Array.isArray(content) ? content[Number(position?.[2])] : undefined
  if (block && block.type === 'image' && 'source' in block && block.source.type === 'file') {
    return new Set([block.source.file_id])
  }
  const ids = new Set<string>()
  for (const message of sent) {
    if (Array.isArray(message.content)) {
      for (const item of message.content) {
        if (item.type === 'image' && 'source' in item && item.source.type === 'file') {
          ids.add(item.source.file_id)
        }
      }
    }
  }
  return ids
}

/**
 * 服务端嫌某张图太大（长或宽超过 4096 像素，多为旧版本原样上传的大图）：
 * 清掉它的 serverId，重发前会从本机原图重新上传，上传时自动缩到 4096 以内。
 * 同一张图缩过还被拒（tried 里已有），就标成不支持，免得这段对话之后每一轮都发不出去。
 */
const shrinkRejectedImage = (
  sessionId: string,
  sent: CreateMessageRequest['messages'],
  error: unknown,
  tried: Set<string>
): boolean => {
  if (!(error instanceof ApiError) || !TOO_LARGE_IMAGE.test(error.message)) {
    return false
  }
  const targets = rejectedImageIds(sent, error.message)
  const session = getSession(sessionId)
  if (targets.size === 0 || !session) {
    return false
  }
  const retry: string[] = []
  const giveUp: string[] = []
  for (const message of session.messages) {
    if (message.role === 'user') {
      for (const file of message.files) {
        if (file.isImage && file.serverId && targets.has(file.serverId)) {
          ;(tried.has(file.id) ? giveUp : retry).push(file.id)
        }
      }
    }
  }
  if (retry.length > 0) {
    retry.forEach((id) => tried.add(id))
    updateSession(sessionId, (current) => ({
      ...current,
      messages: current.messages.map((message) =>
        message.role === 'user' && message.files.some((file) => retry.includes(file.id))
          ? {
              ...message,
              files: message.files.map((file) => (retry.includes(file.id) ? { ...file, serverId: null } : file)),
            }
          : message
      ),
    }))
  }
  if (giveUp.length > 0) {
    markUnsupportedImages(sessionId, (file) => giveUp.includes(file.id))
  }
  if (retry.length === 0) {
    return giveUp.length > 0
  }
  // 上传任务里可能还留着同一个 serverId，清掉后 ensureServerId 才会重新上传
  retry.forEach(cancelUpload)
  persist(sessionId)
  return true
}

/** 用会话里的最新消息替换请求快照：重传前会重置附件的 serverId，快照必须跟着更新 */
const refreshRequest = (sessionId: string, request: Request): Request => {
  const session = getSession(sessionId)
  if (!session) {
    return request
  }
  const byId = new Map(session.messages.map((message) => [message.id, message]))
  const pick = <T extends Message>(message: T): T =>
    (byId.get(message.id) as T | undefined) ?? message
  return {
    history: request.history.map(pick),
    question: pick(request.question),
    prefix: request.prefix,
  }
}

/**
 * 发送前补齐附件的 serverId。
 * - 本轮提问的附件并行补齐，任一失败则整体失败，已成功的照常写回，重试时复用成功结果；
 * - 历史轮次（仅进入上下文的）中没有 serverId 的附件，多为导入的图片：从最新的消息往前逐张补传，
 *   失败静默跳过，该附件不进入本次请求，下次发送时再试。
 */
const prepareFiles = async (sessionId: string, request: Request, signal: AbortSignal) => {
  const epoch = historyEpoch
  // 服务端判定 file_id 失效时会清掉会话里的 serverId，先用最新消息替换请求快照，
  // 否则快照里仍是旧 id，补传会直接复用它。
  request = refreshRequest(sessionId, request)
  const apiKey = useSettings.getState().apiKey ?? ''
  const serverIds = new Map<string, string>()
  // 停止生成立即生效；上传本身不取消（输入框与其他消息可能共用同一任务），完成后照常写回 serverId
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
  const uploads = Promise.allSettled(
    request.question.files.map(async (file) => {
      const serverId = await ensureServerId(apiKey, file)
      if (serverId) {
        serverIds.set(file.id, serverId)
      }
    })
  )
  void uploads.then(() => {
    if (epoch === historyEpoch) {
      saveServerIds(sessionId, serverIds)
    }
  })
  const results = await Promise.race([uploads, aborted])
  const failed = results.find((result) => result.status === 'rejected')
  if (failed) {
    throw failed.reason
  }

  const pending = new Map<string, FileAttachment>()
  for (const [user] of getContextRounds(request.history).toReversed()) {
    for (const file of user.files) {
      if (!file.serverId && !serverIds.has(file.id) && !pending.has(file.id)) {
        pending.set(file.id, file)
      }
    }
  }
  for (const file of pending.values()) {
    signal.throwIfAborted()
    try {
      const serverId = await Promise.race([ensureServerId(apiKey, file), aborted])
      if (serverId) {
        serverIds.set(file.id, serverId)
        saveServerIds(sessionId, new Map([[file.id, serverId]]))
      }
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof UnsupportedImageError) {
        markUnsupportedImages(sessionId, (item) => item.id === file.id)
      }
    }
  }

  // 用补齐后的会话重新取历史与提问，保证请求里都是 serverId
  const session = getSession(sessionId)
  const resolve = <T extends Message>(message: T): T =>
    (session?.messages.find((m) => m.id === message.id) as T | undefined) ?? message
  return {
    history: request.history.map(resolve),
    question: resolve(request.question),
    prefix: request.prefix,
  }
}

/** 本次请求实际会用到的服务端 file_id */
const collectServerFileIds = (request: Request): Set<string> => {
  const ids = new Set<string>()
  const add = (files: FileAttachment[]) => {
    for (const file of files) {
      if (file.serverId) {
        ids.add(file.serverId)
      }
    }
  }
  add(request.question.files)
  for (const [user] of getContextRounds(request.history)) {
    add(user.files)
  }
  return ids
}

/**
 * 服务端判定 file_id 失效时，清掉对应附件的 serverId 并丢弃旧的上传任务，
 * 下一次补齐会重新读取本地原件上传。报错里点名了 file_id 就只重置这些，
 * 没点名（如 invalid file_id）则重置本次请求用到的全部附件。
 */
const reuploadInvalidatedFiles = (sessionId: string, request: Request, error: unknown): boolean => {
  if (!(error instanceof ApiError) || !getFileErrorCode(error)) {
    return false
  }
  const mentioned = extractFileIds(error.message)
  // 重试时原始快照里还是上一轮已被清掉的 serverId，先换成会话里的最新消息
  const targets =
    mentioned.length > 0
      ? new Set(mentioned)
      : collectServerFileIds(refreshRequest(sessionId, request))
  const session = getSession(sessionId)
  if (targets.size === 0 || !session) {
    return false
  }
  const localIds: string[] = []
  const messages = session.messages.map((message) => {
    if (message.role !== 'user') {
      return message
    }
    let changed = false
    const files = message.files.map((file) => {
      if (!file.serverId || !targets.has(file.serverId)) {
        return file
      }
      localIds.push(file.id)
      changed = true
      return { ...file, serverId: null }
    })
    return changed ? { ...message, files } : message
  })
  if (localIds.length === 0) {
    return false
  }
  updateSession(sessionId, (current) => ({ ...current, messages }))
  // 上传任务里可能还留着同一个失效的 serverId，清掉后 ensureServerId 才会重新上传
  localIds.forEach(cancelUpload)
  persist(sessionId)
  return true
}

/** 重传前的退避等待；停止生成时立即返回，由调用方按已停止收尾 */
const waitForRetry = (attempt: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    function onAbort() {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      },
      FILE_RETRY_BASE_DELAY * 2 ** attempt
    )
    signal.addEventListener('abort', onAbort, { once: true })
  })

/**
 * 请求并消费流：先补齐附件的 serverId，再发请求；流式增量按动画帧刷新内存，完成、失败或停止后落盘。
 * 补传失败时回复记为 upload 错误，可重试。
 * 服务端判定 file_id 失效时重新补传后重发，退避重试且次数有上限，超过则按原始报错收尾。
 */
/** 一轮回答正常完成（不含续写）时通知订阅者，自动备份用来计数 */
const replyDoneListeners = new Set<() => void>()
export const onReplyDone = (listener: () => void) => {
  replyDoneListeners.add(listener)
  return () => replyDoneListeners.delete(listener)
}

/** 流式内容写入 store 的最短间隔；画面上的匀速吐字由 Markdown 组件负责 */
const STREAM_FLUSH_MS = 90

const streamReply = async (sessionId: string, initial: AssistantMessage, request: Request) => {
  const controller = new AbortController()
  if (!getSession(sessionId)?.title) {
    titleRequests.add(controller)
  }
  set((state) => ({ streaming: { ...state.streaming, [sessionId]: controller } }))
  let reply = initial
  /** 流式增量每隔一小段时间才写进 store：逐帧写会让整个对话列表每秒重算几十次，长对话里明显卡 */
  let flushTimer: ReturnType<typeof setTimeout> | undefined
  const flush = () => {
    clearTimeout(flushTimer)
    flushTimer = undefined
    updateReply(sessionId, reply)
  }
  streamFlushes.set(sessionId, flush)

  try {
    /** 本次尝试实际发出的消息，报「图片不支持」时据此找到是哪张图 */
    let sentMessages: CreateMessageRequest['messages'] = []
    let imageRetries = 0
    // Freeze retrieval on the first attempt; retries/continuation never re-rank it.
    let archiveSelected = false
    let recallSelected = false
    let selectionStatus:RetrievalDecision['status']|undefined
    // 这次发送里已经缩小重传过的图（本机 id）
    const shrunkImages = new Set<string>()
    for (let attempt = 0; ; attempt += 1) {
      /** 附件补齐前出错属于上传失败，请求还没有发出 */
      let preparing = true
      let receivedContent = false
      try {
        const prepared = await prepareFiles(sessionId, request, controller.signal)
        preparing = false
        // 附件就绪后获取本轮信息；续写沿用原回答快照，重新生成的快照独立保存。
        const latestReminder = prepared.prefix
          ? prepared.prefix.latestReminder
          : createLatestReminder(useSettings.getState())
        reply = { ...reply, latestReminder }
        updateReply(sessionId, reply)
        persist(sessionId)
        // V13.1: no paid V12 pending task is replayed. Default auto mode generates drafts, not applied summaries.
        let history = prepared.history
        let compactionText = ''
        const linkedKeys=new Set<string>()
        let compressedIds=new Set<string>()
        const preference=memoryPreference(useMemoryLibrary.getState(),sessionId)
        const pure=preference.injection==='pure'
        const automatic = !pure && preference.readSummary!==false && useSettings.getState().autoCompact
        const current = getSession(sessionId)
        if(!pure&&current&&preference.readSummary!==false){
          if(current.manualPendingV12){updateSession(sessionId,s=>({...s,manualPendingV12:false}));persist(sessionId)}
          const oldAuto=validCompaction(current,history)
          const oldManual=validManualCompaction(current,withoutCompacted(history,oldAuto))
          const existingJob=current.reviewJobV131
          const unresolved=existingJob?.groups.some(g=>['queued','running','draft','accepted','failed'].includes(g.state))
          if(automatic&&!current.compactionPaused&&!unresolved&&!prepared.prefix){
            const excluded=new Set(current.contextExcluded??[])
            const budgetPreview=previewContextRequest(current,prepared.question,initial.model??MODEL,initial.thinking,initial.search,history,prepared.prefix)
            const predicted=assessWindow(budgetPreview.evidence,useCacheDiagnostics.getState().records,sessionId).high
            if(predicted>getCompactionTrigger()&&preference.strategy!=='pro'){
              try{await runInter(getSession(sessionId)!,history,prepared.question,controller)}
              catch(error){controller.signal.throwIfAborted();updateSession(sessionId,s=>({...s,compactionPaused:true}));persist(sessionId);throw error}
            }else if(predicted>getCompactionTrigger()){
              const rounds=pickRoundsToCompact(history,current,excluded,oldManual,Math.max(0,Math.ceil((predicted-getCompactionTrigger()+24_000)/0.35)))
              if(rounds.length){
                try{
                  // Explicitly keep previous review record until user discards it; no invisible replacement.
                  if(!existingJob||existingJob.groups.every(g=>g.state==='applied')){
                    const job=makeReviewJob(current,history,0,'auto',new Set(rounds.map(r=>r[0].id)))
                    await updateReviewJob(sessionId,job)
                    const result=await runSessionReviewV131(sessionId,job,controller,history)
                    if(job.mode!=='manual')await applyReviewedV131(sessionId,result,controller.signal,history)
                  }
                }catch(error){controller.signal.throwIfAborted();console.warn('历史整理未完成，使用有效原文/档案',error instanceof Error?error.name:'Error')}
                // Avoid repeated paid attempts. The user can explicitly resume/new job.
                const reviewed=getSession(sessionId)?.reviewJobV131
                if(!reviewed||reviewed.groups.some(g=>g.state!=='applied')){updateSession(sessionId,s=>({...s,compactionPaused:true}));persist(sessionId)}
              }
            }
          }
          const latest=getSession(sessionId)
          if(!latest||automatic!==useSettings.getState().autoCompact||JSON.stringify(latest.contextExcluded??[])!==JSON.stringify(current.contextExcluded??[]))throw new Error('上下文设置已变化，请重试')
          const auto=validCompaction(latest,history)
          const afterAuto=withoutCompacted(history,auto),manual=validManualCompaction(latest,afterAuto)
          history=withoutCompacted(afterAuto,manual)
          compressedIds=new Set([...(auto?.msgIds??[]),...(manual?.msgIds??[])])
          compactionText=[compactionSystem(auto),compactionSystem(manual)].filter(Boolean).join('\n\n')
          for(const block of [...(auto?.blocks??[]),...(manual?.blocks??[])])if(block.memoryKey)linkedKeys.add(block.memoryKey)
        }
        let memoryData = withoutLinkedMemories(useMemoryLibrary.getState(),sessionId,linkedKeys)
        const recent=recentMemoryContext(prepared.history,new Set(getSession(sessionId)?.contextExcluded??[]),prepared.question.content)
        let selectedIds:string[]=[]
        let notes=reply.memoryTrace?.notes??[], calls=reply.memoryTrace?.calls??0
        if (!archiveSelected) {
          let selected:string[]=[],policy:RetrievalDecision|undefined
          const vectorCandidates=dynamicMemoryEntries(memoryData,sessionId)
          const rawVectors=!pure&&!prepared.prefix&&preference.semantic&&preference.retrieval!=='all'?await semanticScores(vectorCandidates,prepared.question.content+'\n'+recent,controller.signal):undefined
          memoryData=withoutLinkedMemories(useMemoryLibrary.getState(),sessionId,linkedKeys)
          const vectors=rawVectors?Object.fromEntries(dynamicMemoryEntries(memoryData,sessionId).filter(e=>vectorCandidates.some(v=>v.id===e.id&&v.text===e.text&&v.libraryId===e.libraryId)).flatMap(e=>rawVectors[e.id]===undefined?[]:[[e.id,rawVectors[e.id]!]])):undefined
          if(!pure&&!prepared.prefix&&preference.retrieval==='smart'&&dynamicMemoryEntries(memoryData,sessionId).length) {
            const candidates=dynamicMemoryEntries(memoryData,sessionId)
            const result=await smartSelect(useSettings.getState().apiKey??'',candidates,prepared.question.content,recent,controller.signal,sessionId,vectors)
            selectedIds=result.ids;selected=result.ids;notes=result.notes;calls=result.calls;policy=result
            // Respect edits, revocations and binding changes during asynchronous selection.
            memoryData=withoutLinkedMemories(useMemoryLibrary.getState(),sessionId,linkedKeys)
            const active=new Map(dynamicMemoryEntries(memoryData,sessionId).map(e=>[e.id,e.text]))
            selected=selected.filter(id=>candidates.some(e=>e.id===id&&active.get(id)===e.text))
            if(JSON.stringify(getSession(sessionId)?.contextExcluded??[])!==JSON.stringify(current?.contextExcluded??[]))throw Error('检索期间上下文设置已改变，请重试')
          }
          reply = { ...reply, memoryArchive: pure?undefined:prepared.prefix
            ? prepared.prefix.memoryArchive
            : snapshotArchive(memoryData, sessionId, prepared.question.content,recent,selected,preference.pinned,preference.retrieval==='all',policy,vectors) }
          selectionStatus=policy?.status
          archiveSelected = true
        }
        const authorizeRecall=compactionRecallAuthorizer(prepared.history,compressedIds,getSession(sessionId))
        if(!recallSelected) {
          reply={...reply,compactionRecall:pure?undefined:prepared.prefix ? prepared.prefix.compactionRecall : selectCompactionRecall(prepared.history,compressedIds,prepared.question.content,getSession(sessionId),recent)}
          recallSelected=true
        }
        const currentRecall=pure||preference.readSummary===false?undefined:authorizeRecall(reply.compactionRecall)
        const authorizeArchive = archiveAuthorizer(memoryData, sessionId)
        const currentArchive = pure?undefined:authorizeArchive(reply.memoryArchive)
        const excludedForMemory=new Set(getSession(sessionId)?.contextExcluded??[])
        if(JSON.stringify(memoryPreference(memoryData,sessionId))!==JSON.stringify(preference))throw Error('记忆设置已变化，请重试')
        const fixed=pure?[]:fixedSnapshotEntries(memoryData,sessionId)
        const fixedText=fixedSnapshotText(fixed)
        if(!pure&&!currentArchive?.entries.length)notes=[...new Set([...notes,'本轮未携带动态记忆'])]
        reply = { ...reply, memoryArchive: currentArchive, memoryFixed:fixed, compactionRecall: currentRecall,
          memoryTrace:{injection:preference.injection,retrieval:preference.retrieval,fixed,notes,calls,summaryChars:compactionText.length,reused:[],selection:selectionStatus} }
        updateReply(sessionId, reply)
        persist(sessionId)
        const built = buildAccountedRequest(
          SYSTEM_PROMPT,history,
          prepared.question,
          prepared.prefix,
          initial.thinking ?? false,
          latestReminder,
          getSession(sessionId),preference.injection,fixedText,compactionText,
          {toolHistory:preference.toolHistory!==false&&!preference.privateMode,compression:compressedSourceStats(prepared.history,compressedIds,excludedForMemory),previous:()=>'',currentRecall:compactionRecallText(currentRecall),
            current:[archiveSnapshotText(currentArchive),compactionRecallText(currentRecall)].filter(Boolean).join('\n\n') }
        )
        sentMessages = built.messages
        const requestBody:CreateMessageRequest = {
            model: initial.model ?? MODEL,
            system: built.system,
            messages: built.messages,
            thinking: { type: initial.thinking ? 'enabled' : 'disabled' },
            safety_check: SAFETY_CHECK,
            tools: preference.privateMode ? [] : serverTools(initial.search ?? false),
            ...(titleRequests.has(controller) ? { title: { enabled: true } } : {}),
          }
        const windowProfile=windowConfig(preference,memoryData.enabled,getSession(sessionId)?.compactionRecallEnabled!==false,activeMemoryLibraries(memoryData,sessionId))
        const evidence=windowEvidence(requestBody,measureRequest(requestBody,built.parts),requestFiles(prepared.history,prepared.question),windowProfile)
        const finalWindow=assessWindow(evidence,useCacheDiagnostics.getState().records,sessionId)
        if(finalWindow.blocked)throw new Error(`预计输入风险 ${finalWindow.high.toLocaleString()} tokens，预留输出后可能超窗。原文未删除或擅自排除。请查看上下文详细预算；可整理长事件或明确调整发送范围，再重试。${finalWindow.unknown?' 文档或网页内容存在不可见开销，估算不是硬上限。':''}`)
        const tools=built.messages.flatMap(m=>m.role==='assistant'&&Array.isArray(m.content)?m.content.flatMap(b=>b.type==='server_tool_use'?[b.name]:[]):[])
        reply={...reply,requestPreview:{question:prepared.question.content,summary:compactionText,tools,estimate:finalWindow.high,selected:selectedIds}}
        updateReply(sessionId,reply)
        const events=streamMessage(useSettings.getState().apiKey??'',requestBody,
          controller.signal,
          { kind: 'chat', scope: sessionId, label: '普通聊天', replyId:reply.id, budgetParts:built.parts,windowEvidence:evidence }
        )
        const blockIndexes = new Map<number, number>()
        for await (const event of events) {
          receivedContent ||= event.type === 'content_block_start'
          if (
            event.type === 'message_delta' &&
            (event.delta.stop_reason === 'end_turn' || event.delta.stop_reason === 'max_tokens') &&
            event.delta.title?.trim() &&
            titleRequests.has(controller) &&
            !controller.signal.aborted &&
            !get().importingHistory
          ) {
            const title = event.delta.title.trim()
            updateSession(sessionId, (session) => (session.title ? session : { ...session, title }))
            titleRequests.delete(controller)
          }
          reply = applyEvent(reply, event, Date.now(), blockIndexes)
          if (document.visibilityState === 'hidden') {
            flush()
          } else {
            flushTimer ??= setTimeout(flush, STREAM_FLUSH_MS)
          }
        }
        reply = settleReply(reply, 'done', Date.now())
        break
      } catch (error) {
        if (controller.signal.aborted) {
          reply = settleReply(reply, 'stopped', Date.now())
          break
        }
        if (preparing) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'upload',
            message: '',
            localMessage: describeUploadError(error),
            retryable: isRetryableApiError(error),
          })
          break
        }
        // 图片尺寸太大：从本机原图缩小后重新上传，再重发
        if (
          imageRetries < IMAGE_RETRY_LIMIT &&
          !receivedContent &&
          shrinkRejectedImage(sessionId, sentMessages, error, shrunkImages)
        ) {
          imageRetries += 1
          attempt -= 1
          continue
        }
        // 图片格式不被接受：把那张图标成不支持（之后只展示、不发送），再重发
        if (
          imageRetries < IMAGE_RETRY_LIMIT &&
          !receivedContent &&
          dropRejectedImage(sessionId, sentMessages, error)
        ) {
          imageRetries += 1
          attempt -= 1
          continue
        }
        // 附件失效：重新补传后重发。收到过内容块（含丢弃的客户端工具）后不自动重发。
        if (
          attempt < FILE_RETRY_LIMIT &&
          !receivedContent &&
          reuploadInvalidatedFiles(sessionId, request, error)
        ) {
          await waitForRetry(attempt, controller.signal)
          if (controller.signal.aborted) {
            reply = settleReply(reply, 'stopped', Date.now())
            break
          }
          continue
        }
        if (error instanceof ApiError && error.kind === 'interrupted' && reply.stopReason) {
          // 已收到 message_delta 的结束原因，只是缺了结尾的 message_stop
          reply = settleReply(reply, 'done', Date.now())
        } else if (error instanceof ApiError) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: error.kind,
            message: error.message,
            status: error.status,
            localMessage: error.localMessage,
          })
        } else {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'protocol',
            message: error instanceof Error ? error.message : String(error),
          })
        }
        break
      }
    }
  } finally {
    titleRequests.delete(controller)
    streamFlushes.delete(sessionId)
    clearTimeout(flushTimer)
    updateReply(sessionId, reply)
    set((state) => ({
      streaming: Object.fromEntries(
        Object.entries(state.streaming).filter(([id]) => id !== sessionId)
      ),
    }))
    persist(sessionId)
    // 生成完时用户不在这个对话：侧栏亮一个小点
    if (reply.status === 'done' && get().activeId !== sessionId) {
      setUnread(sessionId, true)
    }
    if (reply.status === 'done' && !request.prefix) {
      replyDoneListeners.forEach((listener) => listener())
      const session = getSession(sessionId)
      if (session && reply.stopReason !== 'refusal') {
        try {consumeMemoryPins(sessionId,reply.memoryArchive?.entries.filter(e=>e.reason==='手动指定').map(e=>e.id)??[])}catch{/* 本地设置保存失败不影响已完成回答 */}
        if(reply.memoryTrace?.injection!=='pure')void yesterdayDiary(session,useSettings.getState().apiKey??'').catch(()=>console.warn('日记草稿生成失败'))
        if(reply.memoryTrace?.injection!=='pure') void noteMemoryReply(session, reply.id, useSettings.getState().apiKey ?? '').catch(error => console.warn('自动整理记忆未完成', error))
      }
    }
  }
}
