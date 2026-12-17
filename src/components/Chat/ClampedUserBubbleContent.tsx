import { useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown } from "../../shared/ui/icons";
import { COMPOSER_TAB_SIZE_CLASS } from "./chatInput/chatInputClasses";
import { useOnFindHit } from "../../features/conversation-find/useFindRevealHit";
import { isChatChipTarget } from "../../features/chat/chips/chatChipMarker";
import { usePanelDismiss } from "../../shared/ui/usePanelDismiss";

interface ClampedUserBubbleContentProps {
  children: ReactNode;
  /** 点击正文；事件的 currentTarget 是正文容器，可用来换算点击位置。不传时正文不可点。 */
  onClick?: (event: MouseEvent<HTMLDivElement>) => void;
  /** 正文排版；默认是用户气泡的纯文本口径（保留换行、可点进编辑），Markdown 正文要换掉。 */
  contentClassName?: string;
  /**
   * 折叠高度；默认 4 行（标题行也算一行）。自定义时也要按整行写，在 tailwind.config.ts
   * 的 maxHeight 里登记 `<n>lh` 具名 token，不要写 em / px，否则会切在一行中间。
   */
  collapsedMaxHeightClass?: string;
  /**
   * 折叠渐变起点色。必须与外层气泡底色一致，否则底部会出现异色“蒙版条”
   * （原先写死浅灰渐变，而气泡是 bg-surface-active）。
   */
  fadeFromClass?: string;
  /** 展开浮层底色，与外层气泡一致。 */
  panelBgClass?: string;
  /** 所属 segment；对话内查找命中它且正文被折叠时自动展开。 */
  findSegmentId?: string;
}

/** 正文行高；渐隐层要用同一行高，`h-user-bubble-fade`（1lh）才等于正文一行。 */
const LINE_HEIGHT_CLASS = "leading-relaxed";
const CONTENT_CLASS = `${LINE_HEIGHT_CLASS} whitespace-pre-wrap text-fg [&>.inline-flex]:whitespace-normal cursor-pointer ${COMPOSER_TAB_SIZE_CLASS}`;
/** 默认折叠高度：4 整行（tailwind maxHeight `user-bubble-clamp` = 4lh）。 */
export const COLLAPSED_MAX_HEIGHT_CLASS = "max-h-user-bubble-clamp";
/** 折叠渐隐层高度：1 整行（tailwind height `user-bubble-fade` = 1lh），只压暗最后一行。 */
export const COLLAPSED_FADE_HEIGHT_CLASS = "h-user-bubble-fade";
/** 不传 fadeFromClass / panelBgClass 时对应的外层气泡底色；调用方外壳要用它，保证三者同色。 */
export const CLAMPED_BUBBLE_DEFAULT_BG_CLASS = "bg-surface-active";
const DEFAULT_FADE_FROM_CLASS = "from-surface-active";
/** 展开浮层上的标记类与收起箭头选择器；查找命中时据此收起其它已展开的气泡。 */
const PANEL_MARKER_CLASS = "sd-bubblePanel";
const TOGGLE_SELECTOR = '[data-testid="user-bubble-toggle"]';

/**
 * 用户气泡正文：默认折叠成 4 整行；展开后浮在后续内容之上（原位置保持折叠高度，
 * 不顶动上下文），浮层限高、内部滚动，右下角箭头始终可见。
 * 浮层的负 inset 抵消外层气泡的 `px-5 py-3`，正好盖住整个气泡。
 */
export function ClampedUserBubbleContent({
  children,
  onClick,
  fadeFromClass = DEFAULT_FADE_FROM_CLASS,
  panelBgClass = CLAMPED_BUBBLE_DEFAULT_BG_CLASS,
  contentClassName = CONTENT_CLASS,
  collapsedMaxHeightClass = COLLAPSED_MAX_HEIGHT_CLASS,
  findSegmentId,
}: ClampedUserBubbleContentProps) {
  const { t } = useTranslation("chat");
  const rootRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [hasOverflow, setHasOverflow] = useState(false);
  const [collapsedHeight, setCollapsedHeight] = useState<number | null>(null);
  const expanded = collapsedHeight !== null;
  useOnFindHit(hasOverflow && !expanded ? [findSegmentId] : [], () => {
    // 与手动展开一致只留一条：点一下其它已展开气泡的收起箭头（复用它们自己的收起逻辑）。
    // 不派发全局 pointerdown，免得把抽屉浮层、终端选区条等其它“点外面关闭”的也关掉。
    for (const panel of document.querySelectorAll<HTMLElement>(`.${PANEL_MARKER_CLASS}`)) {
      if (rootRef.current?.contains(panel)) continue;
      panel.querySelector<HTMLButtonElement>(`${TOGGLE_SELECTOR}[aria-expanded="true"]`)?.click();
    }
    setCollapsedHeight(rootRef.current?.offsetHeight ?? 0);
  });

  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el || expanded) return;
    const update = () => setHasOverflow(el.scrollHeight > el.clientHeight + 1);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [children, expanded]);

  usePanelDismiss(rootRef, expanded, () => setCollapsedHeight(null));

  // 在气泡里拖选文字（准备复制）时，松开鼠标的那次 click 不应进入编辑。
  // 点在包裹上（`[data-chat-chip]`）由包裹自己处理，兜底不进编辑，免得刚发出的消息被撤回。
  const handleContentClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!onClick || isChatChipTarget(event.target)) return;
    const selection = window.getSelection();
    if (
      selection &&
      !selection.isCollapsed &&
      selection.toString().trim() &&
      event.currentTarget.contains(selection.anchorNode)
    ) {
      return;
    }
    onClick(event);
  };
  const toggleLabel = expanded ? t("bubble.collapse") : t("bubble.expand");
  const toggle = hasOverflow && (
    <button
      type="button"
      data-testid="user-bubble-toggle"
      aria-expanded={expanded}
      aria-label={toggleLabel}
      title={toggleLabel}
      onClick={(event) => {
        event.stopPropagation();
        setCollapsedHeight(expanded ? null : (rootRef.current?.offsetHeight ?? 0));
      }}
      className={`absolute flex h-5 w-5 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg ${
        expanded ? "right-2 bottom-1.5" : "-right-3 -bottom-1.5"
      }`}
    >
      <ChevronDown
        size={14}
        className={`transition-transform duration-200 ${expanded ? "rotate-180" : ""}`}
      />
    </button>
  );

  return (
    <div
      ref={rootRef}
      className="relative"
      style={expanded ? { height: collapsedHeight } : undefined}
    >
      {expanded ? (
        <div
          data-testid="user-bubble-panel"
          className={`sd-bubblePanel absolute inset-x-0 top-0 -mx-5 -mt-3 z-30 rounded-bubble border border-line shadow-lg ${panelBgClass}`}
        >
          <div
            ref={contentRef}
            onClick={handleContentClick}
            className={`max-h-[min(60vh,32rem)] overflow-y-auto overscroll-contain px-5 pt-3 pb-7 ${contentClassName}`}
          >
            {children}
          </div>
          {toggle}
        </div>
      ) : (
        <>
          <div
            ref={contentRef}
            onClick={handleContentClick}
            className={`${collapsedMaxHeightClass} overflow-hidden ${contentClassName}`}
          >
            {children}
          </div>
          {hasOverflow && (
            <div
              className={`pointer-events-none absolute inset-x-0 bottom-0 ${LINE_HEIGHT_CLASS} ${COLLAPSED_FADE_HEIGHT_CLASS} bg-gradient-to-t ${fadeFromClass} to-transparent`}
            />
          )}
          {toggle}
        </>
      )}
    </div>
  );
}
