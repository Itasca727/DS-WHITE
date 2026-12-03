import './WhiteV12.css'
// WHITE V11 source upgrade
import clsx from "clsx";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ContextAccountingPanel } from "./ContextAccountingPanel.js";
import { useMemoryLibrary,memoryPreference } from "../../services/memoryLibrary.js";
import { useExitGhost } from "../../utils/exitGhost.js";
import { useTranslate } from "../../i18n/index.js";
import { getVisibleMessages } from "../../services/chat/branches.js";
import { estimateTokens } from "../../services/chat/context.js";
import { getContextRounds, getReplyText } from "../../services/chat/reply.js";
import {
  setContextCompress,
  setCompactionProtected,
  setCompactionRecallEnabled,
  setCompactionProfile,
  setCompactionPaused,
  restoreCompression,
  useChatStore,
  setContextExcluded,
  setContextExcludedExact,
  setContextExcludedMany,
} from "../../services/chat/store.js";
import type {
  AssistantMessage,
  Session,
  UserMessage,
} from "../../services/chat/types.js";
import { validCompaction, validManualCompaction, withoutCompacted, canCompactRound, compactionProfile, getKeepTokens } from "../../services/chat/compaction.js";
import { setAutoCompact, useSettings } from "../../services/settings.js";
import { Button } from "../base/Button.js";
import { Modal } from "../base/Modal.js";
import styles from "./ContextPanel.module.css";
import { useEdgeSwipeBack } from "../historySearch/useEdgeSwipeBack.js";

/** 只取开头一小段再压空白：长回复整段跑正则，几百轮下来很慢 */
const preview = (text: string) => {
  const line = (text || "").slice(0, 200).replace(/\s+/g, " ").trim();
  return line.length > 72 ? `${line.slice(0, 72)}…` : line;
};

// 每条消息的 token 估算和预览只算一次：消息对象不变就直接复用
const userCache = new WeakMap<UserMessage, { tokens: number; text: string }>();
const replyCache = new WeakMap<
  AssistantMessage,
  { tokens: number; text: string }
>();
const userInfo = (user: UserMessage) => {
  let info = userCache.get(user);
  if (!info) {
    info = {
      tokens: estimateTokens(user.content),
      text: preview(user.content),
    };
    userCache.set(user, info);
  }
  return info;
};
const replyInfo = (reply: AssistantMessage) => {
  let info = replyCache.get(reply);
  if (!info) {
    const text = getReplyText(reply);
    info = { tokens: estimateTokens(text), text: preview(text) };
    replyCache.set(reply, info);
  }
  return info;
};
const roundTokens = ([user, reply]: [UserMessage, AssistantMessage]) =>
  userInfo(user).tokens + replyInfo(reply).tokens;

/** 每行固定高度（两行文字 + 上下留白 + 分隔线），长列表只渲染屏幕附近的行 */
const ROW_HEIGHT = 66;
/** 超过这么多轮才按窗口渲染；少的时候全部画出来 */
const WINDOW_FROM = 120;
/** 窗口上下各多画几行，快速滑动时不露白 */
const OVERSCAN = 12;

/** 压缩轮数的常用值 */
const QUICK_COUNTS = [50, 100, 500, 800, 1000];
/** 「最近 N 轮」的快捷范围，从大到小 */
const RECENT_COUNTS = [20, 10, 5];
/** 上下文窗口上限（DeepSeek 1M） */


/** token 数加千分位，好读 */
const fmt = (value: number) => Math.round(value).toLocaleString("en-US");

/**
 * 上下文管理：顶部只回答「这次大概要发多少」，下面分两块——
 * 压缩早期对话（步进器 + 常用值 + 自动压缩开关），和发送哪些轮次（范围分段 + 逐轮勾选）。
 * 说明文字平时收起，点标题旁的「?」再看。
 */
export const ContextPanel = ({
  session,
  onClose,
  onMemory,
  onFavorites,
}: {
  session: Session;
  onClose: () => void;
  onMemory?: () => void;
  onFavorites?: () => void;
}) => {
  const t = useTranslate();
  const maskRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useExitGhost(maskRef);
  useExitGhost(panelRef);
  // 和搜索页一样：从左边缘右滑返回
  useEdgeSwipeBack(
    panelRef,
    true,
    () => {},
    () => {
      panelRef.current?.setAttribute("data-no-exit", "");
      onClose();
    },
  );
  const rounds = useMemo(
    () => getContextRounds(getVisibleMessages(session)),
    [session],
  );
  const excluded = useMemo(
    () => new Set(session.contextExcluded ?? []),
    [session.contextExcluded],
  );
  const compress = session.contextCompress ?? 0;
  const busy = useChatStore(state => Boolean(state.streaming[session.id]));
  const [targetCount,setTargetCount] = useState(compress);
  const [showSummaries,setShowSummaries] = useState(false);
  const [restoring,setRestoring] = useState(false);
  const [restoreError,setRestoreError] = useState('');
  const [showVersions,setShowVersions] = useState(false);
  const profile=compactionProfile(session);
  const versions=session.compactionVersions ?? [];
  const restore=async (action:Parameters<typeof restoreCompression>[1],prompt:string)=>{
    if(!window.confirm(prompt+' 此操作仅改变压缩状态，不删除聊天记录、记忆库或收藏。将暂停本会话的新自动压缩；缓存可能重建。'))return;
    setRestoring(true);setRestoreError('');
    try { await restoreCompression(session.id,action);setTyped(null);setTargetCount(0); }
    catch(error){setRestoreError(error instanceof Error?error.message:String(error))}
    finally{setRestoring(false)}
  };
  const protectedIds = useMemo(()=>new Set(session.compactionProtectedIds ?? []),[session.compactionProtectedIds]);
  const autoCompact = useSettings((state) => state.autoCompact);
  const pure=useMemoryLibrary(data=>memoryPreference(data,session.id).injection==='pure');
  const compaction = useMemo(
    () =>
      autoCompact&&!pure
        ? validCompaction(session, getVisibleMessages(session))
        : undefined,
    [session, autoCompact,pure],
  );
  const compactedIds = useMemo(
    () => new Set(compaction?.msgIds ?? []),
    [compaction],
  );
  // 输入框里的文字：允许暂时为空，失焦后回到实际值
  const manual = useMemo(()=>pure?undefined:validManualCompaction(session,withoutCompacted(getVisibleMessages(session),compaction)),[session,compaction,pure]);
  const [typed, setTyped] = useState<string | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  /** 打开自动压缩前先确认：它是全局设置，对所有对话生效 */
  const [confirmingAuto, setConfirmingAuto] = useState(false);

  const allIds = useMemo(() => rounds.map(([user]) => user.id), [rounds]);
  // 长列表按窗口渲染：记下滚动位置和列表在滚动区里的起点，只画看得见的那一段
  const listRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 900, listTop: 0 });
  const windowed = rounds.length > WINDOW_FROM;
  useEffect(() => {
    const box = listRef.current;
    if (!box || !windowed) {
      return;
    }
    let frame = 0;
    const measure = () => {
      frame = 0;
      setView({
        top: box.scrollTop,
        height: box.clientHeight,
        listTop: 0,
      });
    };
    const schedule = () => {
      frame ||= requestAnimationFrame(measure);
    };
    measure();
    box.addEventListener("scroll", schedule, { passive: true });
    const observer = new ResizeObserver(schedule);
    observer.observe(box);
    return () => {
      cancelAnimationFrame(frame);
      box.removeEventListener("scroll", schedule);
      observer.disconnect();
    };
  }, [windowed]);
  const first = windowed
    ? Math.max(0, Math.floor((view.top - view.listTop) / ROW_HEIGHT) - OVERSCAN)
    : 0;
  const last = windowed
    ? Math.min(
        rounds.length,
        Math.ceil((view.top + view.height - view.listTop) / ROW_HEIGHT) +
          OVERSCAN,
      )
    : rounds.length;

  // 和发请求时的顺序一致：先去掉排除的轮次和已自动整理的轮次，再把最早 N 轮换成摘要
  const stats = useMemo(() => {
    const included = rounds.filter(([user]) => !excluded.has(user.id));
    const live = included.filter(([user]) => !compactedIds.has(user.id));
    const selected = live.filter(([user])=>manual?.msgIds.includes(user.id));
    const before = selected.reduce((sum, round) => sum + roundTokens(round), 0);
    const after = manual ? estimateTokens(manual.text) : 0;
    const liveTotal = live.reduce((sum, round) => sum + roundTokens(round), 0);
    const memory = compaction ? estimateTokens(compaction.text) : 0;
    return {
      includedCount: included.length,
      manualCount: selected.length,
      manualIds: new Set(selected.map(([user]) => user.id)),
      compactedIncluded: included.filter(([user]) => compactedIds.has(user.id))
        .length,
      before,
      after,
      sent: liveTotal - before + after + memory,
    };
  }, [rounds, excluded, compactedIds, manual, compaction]);
  const selectionPreview = useMemo(()=>rounds.filter(r=>!excluded.has(r[0].id)&&!compactedIds.has(r[0].id)&&canCompactRound(r,session)).slice(0,targetCount),[rounds,excluded,compactedIds,session,targetCount]);
  const { before, after, manualIds } = stats;

  // 当前勾选正好是「全部」或「最近 N 轮」时，分段控件高亮对应项
  const activeRange = useMemo(() => {
    if (rounds.length === 0) {
      return null;
    }
    if (allIds.every((id) => !excluded.has(id))) {
      return "all";
    }
    for (const count of RECENT_COUNTS) {
      const keep = allIds.slice(-count);
      const drop = allIds.slice(0, -count);
      if (
        keep.every((id) => !excluded.has(id)) &&
        drop.every((id) => excluded.has(id))
      ) {
        return count;
      }
    }
    return null;
  }, [rounds.length, allIds, excluded]);

  const applyCompress = (value: number) => {
    const next = Math.max(0, Math.min(rounds.length, Math.floor(value) || 0));
    setTargetCount(next);
  };

  const toggleAuto = () => {
    if (autoCompact) {
      setAutoCompact(false);
    } else {
      setConfirmingAuto(true);
    }
  };

  /** 在轮次卡片自己的列表里把第 index 轮（从 0 数）滚到顶部附近，露出上一轮作分界；不带动外层面板 */
  const scrollToRound = (index: number) => {
    requestAnimationFrame(() => {
      const list = listRef.current;
      if (!list || index < 0) {
        return;
      }
      const target = Math.max(0, index * ROW_HEIGHT - ROW_HEIGHT / 2);
      list.scrollTo({ top: target, behavior: windowed ? "auto" : "smooth" });
    });
  };

  /** 只带最近 count 轮：更早的全部取消勾选 */
  const keepRecent = (count: number) => {
    setContextExcludedExact(session.id, allIds.slice(0, -count));
    // 卡片内的列表滚到保留的第一轮，一眼看到从哪里开始
    scrollToRound(Math.max(0, allIds.length - count));
  };

  const ranges: {
    key: "all" | number;
    label: string;
    aria: string;
    pick: () => void;
  }[] = [
    {
      key: "all",
      label: t("contextRangeAll"),
      aria: t("contextAllOn"),
      pick: () => setContextExcludedExact(session.id, []),
    },
    ...RECENT_COUNTS.map((count) => ({
      key: count,
      label: t("contextRangeRecent", { count }),
      aria: t("contextLastN", { count }),
      pick: () => keepRecent(count),
    })),
  ];

  const shownCount = typed ?? String(targetCount);

  return (
    <>
      <div
        ref={maskRef}
        data-motion="fade"
        className={styles.mask}
        onClick={onClose}
      />
      <aside
        ref={panelRef}
        data-motion="panel"
        className={styles.panel}
        role="dialog"
        aria-label={t("contextManagerTitle")}
      >
        <header className={styles.head}>
          <h2 className={styles.title}>{t("contextManagerTitle")}</h2>
          <button
            type="button"
            className={clsx(styles.help, showHelp && styles.helpOn)}
            aria-label={t("contextHelp")}
            aria-expanded={showHelp}
            onClick={() => setShowHelp((value) => !value)}
          >
            ?
          </button>
          <div className={styles.headSpacer} />
          {onFavorites && <Button variant="outlined" size="s" onClick={onFavorites}>收藏</Button>}
          {onMemory && <Button variant="outlined" size="s" onClick={onMemory}>记忆库</Button>}
          <button
            className={styles.close}
            type="button"
            data-ripple
            onClick={onClose}
            aria-label={t("close")}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 18 18"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M4.5 4.5l9 9M13.5 4.5l-9 9"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </header>

        <div ref={scrollRef} className={styles.scroll}>
          {showHelp ? (
            <div className={styles.helpBox}>
              {(
                [
                  ["contextEstimateLabel", "contextHelpEstimate"],
                  ["contextCompressTitle", "contextCompressHint"],
                  ["contextAutoCompress", "contextAutoCompressHint"],
                  ["contextRangeTitle", "contextHint"],
                ] as const
              ).map(([title, body]) => (
                <p key={title}>
                  <strong>{t(title)}</strong>
                  {t(body)}
                </p>
              ))}
            </div>
          ) : null}

          <ContextAccountingPanel session={session} />

          {/* 压缩早期对话 */}
          <section className={styles.card}>
            <div className={styles.cardHead}>
              <h3 className={styles.cardTitle}>{t("contextCompressTitle")}</h3>
              <span className={styles.cardSub}>{t("contextCompressSub")}</span>
            </div>
            <div className={styles.tags}><span className={styles.tag}>原文保留</span><span className={styles.tagAccent+' '+styles.tag}>{(compaction?.msgIds.length??0)+(manual?.msgIds.length??0)} 轮已整理</span></div>
            {session.compactionNotice&&<div className={styles.stackNote} role="status">最近整理：{session.compactionNotice.saved} 轮已归档 · {session.compactionNotice.kept+session.compactionNotice.failed+session.compactionNotice.deferred} 轮保留原文{session.compactionPaused?' · 自动整理已暂停':''}<details><summary>整理详情</summary><div>{session.compactionNotice.calls} 次整理调用 · {session.compactionNotice.reasons.join('、')||'全部通过校验'}</div></details></div>}
            <details className="white-v12-fold"><summary>手动整理与档案</summary>
            <div className={styles.stepRow}>
              <span className={styles.stepWord}>
                {t("contextCompressEarliest")}
              </span>
              <div className={styles.stepper}>
                <button
                  type="button"
                  aria-label={t("contextCompressLess")}
                  onClick={() => {
                    setTyped(null);
                    applyCompress(targetCount - 1);
                  }}
                >
                  −
                </button>
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label={t("contextCompressCount")}
                  value={shownCount}
                  onChange={(event) => {
                    const digits = event.target.value
                      .replace(/\D/g, "")
                      .slice(0, 5);
                    setTyped(digits);
                    applyCompress(digits ? Number(digits) : 0);
                  }}
                  onFocus={(event) => event.target.select()}
                  onBlur={() => setTyped(null)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.currentTarget.blur();
                    }
                  }}
                />
                <button
                  type="button"
                  aria-label={t("contextCompressMore")}
                  onClick={() => {
                    setTyped(null);
                    applyCompress(targetCount + 1);
                  }}
                >
                  +
                </button>
              </div>
              <span className={styles.stepWord}>
                {t("contextCompressRounds")}
              </span>
            </div>
            <div className={styles.quick}>
              {QUICK_COUNTS.map((count) => (
                <button
                  key={count}
                  type="button"
                  className={clsx(targetCount === count && styles.quickOn)}
                  onClick={() => {
                    setTyped(null);
                    applyCompress(count);
                  }}
                >
                  {count}
                </button>
              ))}
            </div>
            <label className={styles.stackNote}>压缩保真度 <select value={profile} disabled={busy||restoring} onChange={e=>setCompactionProfile(session.id,e.target.value==='balanced'?'balanced':'detail')}>
              <option value="detail">细节优先（默认）</option><option value="balanced">均衡节省</option>
            </select></label>
            <p className={styles.stackNote}>{profile==='detail'?'事件候选最多 24 轮、约 12 KB；全短句事件不付费整理；混合事件短句逐字保留。':'事件候选最多 36 轮、约 21 KB；全短句事件不付费整理；混合事件短句逐字保留。'} 自动压缩近期原文保留目标约 {fmt(getKeepTokens(session))} 估算 tokens。只影响新摘要；不是语义保留率保证。</p>
            <p className={styles.stackNote}>本次选择预计 {selectionPreview.length} 轮，约 {fmt(selectionPreview.reduce((n,r)=>n+roundTokens(r),0))} tokens 原文；实际节省量在成功后显示。</p>
            <p className={styles.stackNote}>手动压缩不再直接截取。选择轮数后确认，下次发送时分批调用 AI（额外计费）。仅通过校验并保存的事件替换请求原文；失败或收益不足的事件保留原文。每次最多 48 次整理调用。已保护、附件和工具轮次跳过。</p>
            <div className={styles.quick}>
              <button type="button" disabled={busy || restoring || !selectionPreview.length} onClick={()=>{if(window.confirm(`确认下次发送时对最早 ${targetCount} 个可压缩轮次进行 AI 分批整理？会产生额外 API 费用。原文仍保留在本机聊天记录，不会因压缩而删除。`))setContextCompress(session.id,targetCount)}}>确认分批压缩</button>
              <button type="button" disabled={busy||restoring} onClick={()=>{setTargetCount(0);setTyped(null);setContextCompress(session.id,0)}}>撤销手动压缩</button>
            </div>
            {session.safeManualRequested && compress>0 && !manual ? <p className={styles.stackNote}>待整理或摘要失效：已指定 {compress} 轮（下次发送时整理仍符合条件的轮次；未完成摘要不会替换原文）。</p>:null}
            {!session.safeManualRequested && compress>0 ? <p className={styles.stackNote}>检测到旧版手动压缩设置，已暂停使用粗略摘要；请重新确认。</p>:null}
            {session.compaction && !compaction && autoCompact ? <p className={styles.stackNote}>旧版或失效的自动摘要未使用，原文恢复参与请求。</p>:null}
            {(compaction || manual) ? <div className={styles.resultText}>
              <p className={styles.stackNote}>已保存 {((compaction?.blocks?.length ?? 0)+(manual?.blocks?.length ?? 0))} 个独立摘要块，覆盖 {((compaction?.msgIds.length ?? 0)+(manual?.msgIds.length ?? 0))} 轮。自动压缩估算：{fmt(rounds.filter(([u])=>compactedIds.has(u.id)).reduce((n,r)=>n+roundTokens(r),0))} → {fmt(estimateTokens(compaction?.text ?? ''))} tokens。</p>
              <button type="button" onClick={()=>setShowSummaries(!showSummaries)}>{showSummaries?'收起':'查看'}压缩摘要全文</button>
              {showSummaries ? <div>
                {(['auto','manual'] as const).map(kind=>{
                  const saved=kind==='auto'?session.compaction:session.manualCompaction;
                  const active=kind==='auto'?compaction:manual;
                  return (saved?.blocks ?? []).map((block,index)=>active?.blocks?.includes(block)?<details key={`${kind}-${index}`} style={{margin:'8px 0'}}>
                    <summary>{kind==='auto'?'自动':'手动'}档案 {index+1} · {block.event?new Date(block.event.from).toLocaleDateString()+' · ':''}{block.msgIds.length} 轮 · {fmt(rounds.filter(([u])=>block.msgIds.includes(u.id)).reduce((n,r)=>n+roundTokens(r),0))} → {fmt(estimateTokens(block.text))} 估算 tokens</summary>
                    <pre style={{whiteSpace:'pre-wrap',wordBreak:'break-word',maxHeight:300,overflow:'auto'}}>{block.text}</pre>
                    <button type="button" disabled={busy||restoring} onClick={()=>void restore({kind:'block',source:kind,index},'恢复这个摘要块对应的原文，保留其余有效摘要？')}>仅恢复这块原文</button>
                  </details>:null)
                })}
              </div>:null}
            </div>:null}
            <div className={styles.resultText}>
              <strong>压缩回退与版本记录</strong>
              <p className={styles.stackNote}>每次成功压缩前保存状态，最多保留最近 5 个回退点。恢复时按当前分支重新校验，不恢复已经删除、排除或修改的旧内容。回退后暂停本会话新自动压缩。</p>
              <div className={styles.quick}>
                <button type="button" disabled={busy||restoring||!versions.length} onClick={()=>void restore({kind:'version',index:versions.length-1},'回到上一次压缩前？')}>回退上一次</button>
                <button type="button" disabled={busy||restoring||!(session.compaction||session.manualCompaction||session.safeManualRequested||session.contextCompress)} onClick={()=>void restore({kind:'all'},'恢复全部已压缩原文，并取消待执行的手动压缩？如果超过 API 上限，需重新选择适当范围。')}>恢复全部原文</button>
                <button type="button" onClick={()=>setShowVersions(v=>!v)}>{showVersions?'收起':'查看'}回退记录 ({versions.length})</button>
              </div>
              {showVersions?versions.map((version,index)=>({version,index})).reverse().map(({version,index})=><div key={`${version.createdAt}-${index}`} className={styles.stackNote}>
                <div>{new Date(version.createdAt).toLocaleString()} · {version.label} · 已压缩 {(version.auto?.msgIds.length??0)+(version.manual?.msgIds.length??0)} 轮</div>
                <button type="button" disabled={busy||restoring} onClick={()=>void restore({kind:'version',index},'回退到这个状态？此后的回退点将移除。')}>回退到此版本</button>
              </div>):null}
              {restoring?<p role="status">正在保存回退状态…</p>:null}
              {restoreError?<p role="alert">{restoreError}</p>:null}
  
              <p className={styles.stackNote}>{session.compactionPaused?'已暂停。现有有效摘要仍可使用；不会自动重新压缩恢复的原文。':'是否自动压缩仍受全局开关控制。'} 恢复不改变手动排除范围；若历史超出窗口，发送可能失败。若全局自动压缩关闭，自动摘要不会参与请求。</p>
            </div>
            {stats.manualCount > 0 ? (
              <div className={styles.result} aria-live="polite">
                <div className={styles.resultText}>
                  <div className={styles.resultMain}>
                    {fmt(before)} <span>→</span> {fmt(after)}
                  </div>
                  <div className={styles.resultSub}>
                    {t("contextCompressSaved", {
                      count: stats.manualCount,
                      saved: fmt(before - after),
                    })}
                  </div>
                </div>
                <button
                  type="button"
                  className={styles.resultClear}
                  onClick={() => {
                    setTyped(null);
                    setTargetCount(0);
                    setContextCompress(session.id,0);
                  }}
                >
                  {t("contextCompressClear")}
                </button>
              </div>
            ) : null}
            <label className={styles.stackNote}><input type="checkbox" checked={session.compactionRecallEnabled!==false} disabled={busy} onChange={e=>setCompactionRecallEnabled(session.id,e.target.checked)}/> 召回已压缩原文（本地检索，每轮最多 9600 字符，不额外调用 API）</label>
            </details>
            <div className={styles.divider} />
            <div className={styles.autoRow}>
              <div className={styles.autoText}>
                <div className={styles.autoTitle}>
                  {t("contextAutoCompress")}
                </div>
                <div className={styles.autoSub}>{t("contextAutoSub")}</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoCompact}
                aria-label={t("contextAutoCompress")}
                className={clsx(styles.switch, autoCompact && styles.switchOn)}
                onClick={toggleAuto}
              >
                <span />
              </button>
            </div>
            <label className={styles.stackNote}><input type="checkbox" checked={session.compactionPaused===true} disabled={busy||restoring} onChange={e=>setCompactionPaused(session.id,e.target.checked)}/> 暂停本会话新的自动压缩</label>
            {/* 两种压缩同时开着时，说明它们怎么叠加 */}
            {autoCompact && compress > 0 ? (
              <p className={styles.stackNote}>
                自动和手动压缩使用独立摘要；不会重复压缩已经整理的轮次。
              </p>
            ) : null}
          </section>

          {/* 发送哪些轮次 */}
          <section className={clsx(styles.card, styles.rangeCard)}>
            <details className="white-v12-range"><summary>发送范围与原文保护 <span>{excluded.size?`已排除 ${excluded.size} 轮`:'全部纳入'}</span></summary>
            <div className={styles.rangeHead}>
              <div className={styles.rangeTitle}>
                <h3 className={styles.cardTitle}>{t("contextRangeTitle")}</h3>
                <span className={styles.cardSub}>{t("contextRangeSub")}</span>
              </div>
              <button
                type="button"
                className={styles.clearAll}
                disabled={rounds.length === 0 || excluded.size >= allIds.length}
                onClick={() => setContextExcludedMany(session.id, allIds, true)}
              >
                {t("contextClearAll")}
              </button>
            </div>
            <div
              className={styles.segment}
              role="radiogroup"
              aria-label={t("contextRangeTitle")}
            >
              {ranges.map((range) => (
                <button
                  key={range.key}
                  type="button"
                  role="radio"
                  aria-checked={activeRange === range.key}
                  aria-label={range.aria}
                  className={clsx(
                    activeRange === range.key && styles.segmentOn,
                  )}
                  onClick={range.pick}
                >
                  {range.label}
                </button>
              ))}
            </div>
            <div ref={listRef} className={styles.list}>
              {rounds.length === 0 ? (
                <div className={styles.empty}>{t("contextEmpty")}</div>
              ) : (
                <>
                  {first > 0 ? (
                    <div
                      aria-hidden="true"
                      style={{ height: first * ROW_HEIGHT }}
                    />
                  ) : null}
                  {rounds.slice(first, last).map(([user, reply], offset) => (
                    <RoundRow
                      key={user.id}
                      sessionId={session.id}
                      id={user.id}
                      index={first + offset + 1}
                      on={!excluded.has(user.id)}
                      question={
                        userInfo(user).text ||
                        (user.files.length ? t("contextAttachmentOnly") : "…")
                      }
                      answer={replyInfo(reply).text || "…"}
                      tokens={fmt(roundTokens([user, reply]))}
                      protectedRound={protectedIds.has(user.id)}
                      busy={busy}
                      tag={
                        compactedIds.has(user.id)
                          ? t("contextCompactedTag")
                          : manualIds.has(user.id)
                            ? t("contextSqueezedTag")
                            : ""
                      }
                    />
                  ))}
                  {last < rounds.length ? (
                    <div
                      aria-hidden="true"
                      style={{ height: (rounds.length - last) * ROW_HEIGHT }}
                    />
                  ) : null}
                </>
              )}
            </div>
            </details>
          </section>
        </div>
      </aside>
      {confirmingAuto ? (
        <Modal
          title={t("contextAutoConfirmTitle")}
          onClose={() => setConfirmingAuto(false)}
          footer={
            <>
              <Button
                variant="outlined"
                size="m"
                onClick={() => setConfirmingAuto(false)}
              >
                {t("cancel")}
              </Button>
              <Button
                size="m"
                onClick={() => {
                  setAutoCompact(true);
                  setConfirmingAuto(false);
                }}
              >
                {t("contextAutoConfirmOk")}
              </Button>
            </>
          }
        >
          {t("contextAutoConfirmDescription")}
        </Modal>
      ) : null}
    </>
  );
};

/** 一行轮次：只收基本类型，别的行变了它不会跟着重渲染 */
const RoundRow = memo(function RoundRow({
  sessionId,
  id,
  index,
  on,
  question,
  answer,
  tokens,
  tag,
  protectedRound,
  busy,
}: {
  sessionId: string;
  id: string;
  index: number;
  on: boolean;
  question: string;
  answer: string;
  tokens: string;
  tag: string;
  protectedRound: boolean;
  busy: boolean;
}) {
  return (
    <div data-round={id} className={clsx(styles.row, !on && styles.off)}>
      <label className={styles.roundSelect} aria-label={`纳入第 ${index} 轮`}>
      <input
        type="checkbox"
        className={styles.checkInput}
        checked={on}
        onChange={(event) =>
          setContextExcluded(sessionId, id, !event.target.checked)
        }
      />
      <span className={styles.ring} aria-hidden="true">
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
          <path
            d="M6.2 10.4l2.6 2.6 5-5.4"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      </label>
      <span className={styles.body}>
        <span className={styles.line}>
          <span className={styles.index}>{index}</span>
          <span className={styles.user}>{question}</span>
        </span>
        <span className={styles.reply}>{tag ? `[${tag}] ` : ""}{answer}</span>
      </span>
      <span className={styles.side}>
        <span className={styles.tokens}>{tokens}</span>
        <button className={styles.protectButton} type="button" disabled={busy} aria-pressed={protectedRound} onClick={event=>{event.preventDefault();event.stopPropagation();setCompactionProtected(sessionId,id,!protectedRound)}}>{protectedRound?'已保护':'保护原文'}</button>
      </span>
    </div>
  );
});
