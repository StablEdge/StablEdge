/**
 * 对话里的系统样式提示条（不是用户气泡）：半透明底的一条，每项一行，点开看正文。
 * 后台子代理结论送达、跨对话 Agent 来信共用这一套，只换 icon 和 icon 颜色。
 *
 * `compact` 变体是吸顶用的单行精简条：「图标 标签 · 来源 · 标题 +N … 原文 ›」，与单行用户气泡同高
 * 同底色（实色 bg-user-message，不加模糊），只靠行首图标与加粗标签和用户气泡区分。
 */
import { createContext, useContext, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { ChevronDown, ChevronRight, type LucideIcon } from "./icons";
import { useNoticeFindActive } from "./useNoticeFindActive";
import {
  NOTICE_COMPACT_ORIGIN_MAX_PX,
  NOTICE_EASING,
  NOTICE_HOVER_MS,
  NOTICE_ROW_STRUT as ROW_STRUT,
  NOTICE_SEGMENT_SEPARATOR,
} from "./noticeStripConstants";
/** 行内图标尺寸；调用方在 extra 里放的小图标也用它，保持一致。 */
export const NOTICE_ICON_SIZE = 12;

/** 行尾展开按钮与正文竖线的配色：info 是子代理送达；peer 是跨对话来信（整条不用蓝）。 */
export type NoticeTone = "info" | "peer";
const TONE_CLASSES: Record<NoticeTone, { toggle: string; bodyBorder: string }> = {
  info: { toggle: "text-info", bodyBorder: "border-info-border" },
  peer: { toggle: "text-chat-peer", bodyBorder: "border-chat-peer-border" },
};

/** 精简条的一行内容。`toggleLabel` 不传时不可展开，整条只是展示。 */
export interface NoticeCompactSummary {
  icon: LucideIcon;
  /** icon 颜色，语义 token 的 text-* 类。 */
  iconClassName: string;
  label: ReactNode;
  /** 来源段（谁发的、哪条规则），最宽 NOTICE_COMPACT_ORIGIN_MAX_PX。 */
  origin?: ReactNode;
  title: ReactNode;
  /** 末尾的「+N」，已格式化。 */
  more?: ReactNode;
  toggleLabel?: string;
  expanded?: boolean;
  onToggle?: () => void;
}

export interface NoticeStripProps {
  children?: ReactNode;
  testId?: string;
  /** 对话内查找的段落锚点（与用户气泡同名属性）。 */
  segmentId?: string;
  /** 传入时画成单行精简条（吸顶用），不渲染 children。 */
  compact?: NoticeCompactSummary;
}

const ORIGIN_STYLE: CSSProperties = { maxWidth: NOTICE_COMPACT_ORIGIN_MAX_PX };
const HOVER_TRANSITION_STYLE: CSSProperties = {
  transitionDuration: `${NOTICE_HOVER_MS}ms`,
  transitionTimingFunction: NOTICE_EASING,
};

function Separator() {
  return (
    <span aria-hidden className="shrink-0 text-caption text-fg-subtle">
      {NOTICE_SEGMENT_SEPARATOR}
    </span>
  );
}

function CompactContent({ summary }: { summary: NoticeCompactSummary }) {
  const { icon: Icon, origin, more, toggleLabel, expanded = false } = summary;
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <>
      {/* 行高撑子：与 NoticeRow 同理，单行高度跟用户气泡一致，随字号档变化。 */}
      <span aria-hidden className="invisible w-0 shrink-0">
        {ROW_STRUT}
      </span>
      <Icon size={NOTICE_ICON_SIZE} className={`shrink-0 ${summary.iconClassName}`} />
      <span className="shrink-0 text-caption font-medium text-fg">{summary.label}</span>
      {origin ? (
        <>
          <Separator />
          <span
            data-testid="notice-compact-origin"
            className="shrink-0 truncate text-caption"
            style={ORIGIN_STYLE}
          >
            {origin}
          </span>
        </>
      ) : null}
      <Separator />
      <span data-testid="notice-compact-title" className="min-w-0 flex-1 truncate text-caption">
        {summary.title}
      </span>
      {more ? (
        <span
          data-testid="notice-compact-more"
          className="shrink-0 text-caption text-fg-subtle tabular-nums"
        >
          {more}
        </span>
      ) : null}
      {toggleLabel ? (
        <span
          className="flex shrink-0 items-center gap-1 text-caption text-fg-subtle transition-colors group-hover:text-fg"
          style={HOVER_TRANSITION_STYLE}
        >
          {toggleLabel}
          <Chevron size={NOTICE_ICON_SIZE} className="shrink-0" />
        </span>
      ) : null}
    </>
  );
}

const COMPACT_CLASS =
  "group flex w-full min-w-0 items-center gap-1.5 whitespace-nowrap bg-user-message px-5 py-3 text-left leading-relaxed text-fg-secondary";
/** 展开时下方接浮层，下沿两角收直。 */
const COMPACT_RADIUS_CLASS = { open: "rounded-t-lg", closed: "rounded-lg" } as const;

function CompactStrip({ summary, testId }: { summary: NoticeCompactSummary; testId?: string }) {
  if (!summary.toggleLabel) {
    return (
      <div
        data-testid={testId}
        data-notice-compact=""
        className={`${COMPACT_CLASS} ${COMPACT_RADIUS_CLASS.closed}`}
      >
        <CompactContent summary={summary} />
      </div>
    );
  }
  return (
    <button
      type="button"
      data-testid={testId}
      data-notice-compact=""
      aria-expanded={summary.expanded ?? false}
      onClick={summary.onToggle}
      className={`${COMPACT_CLASS} ${COMPACT_RADIUS_CLASS[summary.expanded ? "open" : "closed"]} cursor-pointer focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus`}
    >
      <CompactContent summary={summary} />
    </button>
  );
}

/** 本条提示条是否正被对话内查找命中：命中时各行自动展开，让命中的正文可见。 */
const NoticeFindActiveContext = createContext(false);

export function NoticeStrip({ children, testId, segmentId, compact }: NoticeStripProps) {
  const ref = useRef<HTMLDivElement>(null);
  const findActive = useNoticeFindActive(ref, segmentId !== undefined && !compact);
  if (compact) return <CompactStrip summary={compact} testId={testId} />;
  return (
    <div
      ref={ref}
      data-testid={testId}
      data-conversation-find-segment={segmentId}
      className="flex flex-col gap-1 rounded-lg bg-user-message/80 px-5 py-3 text-fg-secondary backdrop-blur-md"
    >
      <NoticeFindActiveContext.Provider value={findActive}>
        {children}
      </NoticeFindActiveContext.Provider>
    </div>
  );
}

export interface NoticeRowProps {
  icon: LucideIcon;
  /** icon 颜色，语义 token 的 text-* 类。 */
  iconClassName: string;
  /** 行首加粗的状态 / 来源说明。 */
  label: ReactNode;
  /** 标题：可以是纯文本，也可以是自己处理点击的链接（需 stopPropagation）。 */
  title: ReactNode;
  /** 标题后的附加信息（用时、回复标记等），不截断。 */
  extra?: ReactNode;
  /** 收起时显示的一行灰字预览，放不下就截断。 */
  preview?: string;
  expandLabel: string;
  collapseLabel: string;
  /** 展开后的正文；不传时整行只显示来源，不可展开、没有展开按钮。 */
  body?: ReactNode;
  /** 行尾按钮与正文竖线的配色，缺省 info。 */
  tone?: NoticeTone;
  /** 为 true 时自动展开；所在提示条被对话内查找命中时也会自动展开。用户之后仍可自己收起。 */
  forceOpen?: boolean;
  /**
   * 正文的排版：`text`（缺省）是一段正文，限高、超出在框内滚动；`list` 是嵌套的一组 NoticeRow
   * （手风琴），不限高，各行展开后自己限高，免得框套框双层滚动。
   */
  bodyLayout?: NoticeBodyLayout;
  testId?: string;
}

export type NoticeBodyLayout = "text" | "list";
const BODY_LAYOUT_CLASSES: Record<NoticeBodyLayout, string> = {
  text: "max-h-80 overflow-y-auto text-caption text-fg-secondary",
  list: "flex flex-col gap-1",
};

export function NoticeRow({
  icon: Icon,
  iconClassName,
  label,
  title,
  extra,
  preview,
  expandLabel,
  collapseLabel,
  body,
  tone = "info",
  forceOpen = false,
  bodyLayout = "text",
  testId,
}: NoticeRowProps) {
  const findActive = useContext(NoticeFindActiveContext);
  const shouldOpen = forceOpen || findActive;
  const [open, setOpen] = useState(shouldOpen);
  const [lastShouldOpen, setLastShouldOpen] = useState(shouldOpen);
  if (shouldOpen !== lastShouldOpen) {
    // 只在「变成要求展开」的那一刻打开，不把用户后来的收起又强行打开。
    setLastShouldOpen(shouldOpen);
    if (shouldOpen) setOpen(true);
  }
  const toneClasses = TONE_CLASSES[tone];
  const Chevron = open ? ChevronDown : ChevronRight;
  const expandable = body !== undefined && body !== null;
  const toggle = () => setOpen((value) => !value);
  return (
    <div data-testid={testId}>
      {/* 整行可点（标题里的链接自己拦截点击）；键盘走行尾的按钮。 */}
      <div
        onClick={expandable ? toggle : undefined}
        className={`flex w-full min-w-0 items-center gap-1.5 text-left leading-relaxed ${
          expandable ? "cursor-pointer" : ""
        }`}
      >
        {/* 行高撑子：继承气泡正文字号，单行高度与用户发送气泡一致，文字仍用 caption。 */}
        <span aria-hidden className="invisible w-0 shrink-0">
          {ROW_STRUT}
        </span>
        <Icon size={NOTICE_ICON_SIZE} className={`shrink-0 ${iconClassName}`} />
        <span className="shrink-0 text-caption font-medium text-fg">{label}</span>
        <span className="min-w-0 truncate text-caption">{title}</span>
        {extra ? (
          <span className="flex shrink-0 items-center text-caption text-fg-subtle">{extra}</span>
        ) : null}
        {!open && preview ? (
          <span
            data-testid="notice-row-preview"
            className="min-w-0 truncate text-caption text-fg-subtle"
          >
            {preview}
          </span>
        ) : null}
        {expandable ? (
          <button
            type="button"
            aria-expanded={open}
            data-testid="notice-row-toggle"
            onClick={(event) => {
              event.stopPropagation();
              toggle();
            }}
            className={`flex shrink-0 items-center gap-1.5 text-caption ${toneClasses.toggle}`}
          >
            {open ? collapseLabel : expandLabel}
            <Chevron size={NOTICE_ICON_SIZE} className="shrink-0" />
          </button>
        ) : null}
      </div>
      {open && expandable ? (
        <div
          className={`mt-1.5 border-l-2 pl-3 ${BODY_LAYOUT_CLASSES[bodyLayout]} ${toneClasses.bodyBorder}`}
        >
          {body}
        </div>
      ) : null}
    </div>
  );
}
