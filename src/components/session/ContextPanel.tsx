import './WhiteV12.css'
// WHITE V11 source upgrade
import clsx from "clsx";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ContextAccountingPanel } from "./ContextAccountingPanel.js";
import { CompressionReviewPanel } from "./CompressionReviewPanel.js";
import { useMemoryLibrary,memoryPreference } from "../../services/memoryLibrary.js";
import { useExitGhost } from "../../utils/exitGhost.js";
import { useTranslate } from "../../i18n/index.js";
import { getVisibleMessages } from "../../services/chat/branches.js";
import { estimateTokens } from "../../services/chat/context.js";
import { getContextRounds, getReplyText } from "../../services/chat/reply.js";
import {
  setCompactionProtected,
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
import { validCompaction, validManualCompaction, withoutCompacted } from "../../services/chat/compaction.js";

import { Button } from "../base/Button.js";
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
  const busy = useChatStore(state => Boolean(state.streaming[session.id]));
  const protectedIds = useMemo(()=>new Set(session.compactionProtectedIds ?? []),[session.compactionProtectedIds]);
  const autoCompact=useMemoryLibrary(data=>memoryPreference(data,session.id).readSummary!==false);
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
  const manual = useMemo(()=>pure||!autoCompact?undefined:validManualCompaction(session,withoutCompacted(getVisibleMessages(session),compaction)),[session,compaction,pure,autoCompact]);
  const [showHelp, setShowHelp] = useState(false);
  /** 打开自动压缩前先确认：它是全局设置，对所有对话生效 */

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

  const manualIds=useMemo(()=>new Set(manual?.msgIds??[]),[manual]);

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
          {showHelp&&<div className={styles.helpBox}>估算 ≠ API 实测 · 归档保留原文 · 排除不发送 · 整理额外计费</div>}
          <ContextAccountingPanel session={session} />

          <CompressionReviewPanel session={session}/>

          {/* 发送哪些轮次 */}
          <section className={clsx(styles.card, styles.rangeCard)}>
            <details className="white-v12-range"><summary>发送范围与原文保护 <span>{excluded.size?`已排除 ${excluded.size} 轮`:'全部纳入'}</span></summary>
            <div className={styles.rangeHead}>
              <div className={styles.rangeTitle}>
                <h3 className={styles.cardTitle}>{t("contextRangeTitle")}</h3>
              </div>
              <button
                type="button"
                className={styles.clearAll}
                disabled={busy || rounds.length === 0 || excluded.size >= allIds.length}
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
                  disabled={busy}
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
        disabled={busy}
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
