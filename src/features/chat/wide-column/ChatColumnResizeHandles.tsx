import { useRef, useState, type KeyboardEvent, type PointerEvent, type WheelEvent } from "react";
import { useTranslation } from "react-i18next";
import { isZoomWheel } from "../../../shared/localZoomInput";
import { useThemeStore } from "../../../stores/themeStore";
import {
  resetChatColumnWidth,
  setChatColumnCustomWidth,
} from "../../../stores/chatColumnWidthActions";
import { CHAT_SCROLL_ROOT_ATTR } from "../system-turn/constants";
import {
  CHAT_COLUMN_CUSTOM_MAX_PX,
  CHAT_COLUMN_CUSTOM_MIN_PX,
  CHAT_COLUMN_WIDTH_CUSTOM,
} from "../../../shared/theme/chatLayout";
import {
  CHAT_COLUMN_EDGES,
  chatColumnAvailPx,
  chatColumnDragWidth,
  chatColumnKeyWidth,
  wheelDeltaScale,
  type ChatColumnEdge,
} from "./columnResize";
import { CHAT_COLUMN_CUSTOM_VAR, CHAT_NAV_GUTTER_ATTR, CHAT_TIER_ATTR } from "./constants";
import { ColumnHandleGrip } from "./ColumnHandleGrip";
import {
  columnHandleLabel,
  trackColumnGripY,
  type ColumnHandleLabel,
  type ColumnHandleVisual,
} from "./columnGrip";
import { findThreadViewRoot } from "./useChatTypography";

/**
 * 覆盖层与内容列同宽同位置：绝对定位撑满消息列表外层（对话列容器），`max-w-chat` + 左右 auto
 * 外边距居中，宽度与内容列一样随 `--chat-column-max` 变。自身不接指针，只有两条手柄接。
 */
const OVERLAY_CLASS = "pointer-events-none absolute inset-0 mx-auto max-w-chat";
/** 手柄命中区：贴在列边缘外侧（落在列表内边距里，不压正文），平时透明；长相见 ColumnHandleGrip。 */
const HANDLE_CLASS =
  "group pointer-events-auto absolute inset-y-0 w-3 cursor-ew-resize touch-none focus:outline-none";
const HANDLE_EDGE_CLASS: Record<ChatColumnEdge, string> = {
  left: "right-full",
  right: "left-full",
};

interface DragState {
  edge: ChatColumnEdge;
  root: HTMLElement;
  startX: number;
  startWidth: number;
  availPx: number;
  /** 拖动中的列宽；还没移动过为 null，松手时不提交。 */
  width: number | null;
}

interface ColumnMeasure {
  root: HTMLElement;
  width: number;
  availPx: number;
}

/** 量当前列宽（覆盖层就是列）与对话栏可用宽度；不在对话视图里（单独渲染）时为 null。 */
function measureColumn(overlay: HTMLElement | null): ColumnMeasure | null {
  const container = overlay?.parentElement;
  const root = findThreadViewRoot(overlay);
  if (!overlay || !container || !root) return null;
  const rootFontPx = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  return {
    root,
    width: overlay.getBoundingClientRect().width,
    availPx: chatColumnAvailPx(
      container.getBoundingClientRect().width,
      rootFontPx,
      root.hasAttribute(CHAT_NAV_GUTTER_ATTR),
    ),
  };
}

/** 拖动中逐帧预览：直接改根节点上的档位属性与列宽变量，不经 React、不写持久化。 */
function previewColumnWidth(root: HTMLElement, px: number): void {
  root.setAttribute(CHAT_TIER_ATTR, CHAT_COLUMN_WIDTH_CUSTOM);
  root.style.setProperty(CHAT_COLUMN_CUSTOM_VAR, `${px}px`);
}

/**
 * 手柄条是滚动容器的兄弟节点，滚轮落在上面不会滚到消息列表，这里转给它：先在容器上派发一份
 * wheel（useChatScroll 据此记一次用户滚动、上翻时锁住贴底跟随，和直接在列表上滚一致），再按增量滚动。
 * Ctrl + 滚轮是缩放，不转（macOS 上 ⌘ + 滚轮同样是缩放）。
 */
function forwardWheel(overlay: HTMLElement | null, event: WheelEvent<HTMLDivElement>): void {
  if (isZoomWheel(event)) return;
  const scrollSelector = `[${CHAT_SCROLL_ROOT_ATTR}]`;
  const scroller = overlay?.parentElement?.querySelector<HTMLElement>(scrollSelector);
  if (!scroller) return;
  const { deltaX, deltaY, deltaMode } = event;
  scroller.dispatchEvent(new globalThis.WheelEvent("wheel", { deltaX, deltaY, deltaMode }));
  const scale = wheelDeltaScale(deltaMode, scroller.clientHeight);
  scroller.scrollTop += deltaY * scale;
  scroller.scrollLeft += deltaX * scale;
}

/**
 * 对话区左右两侧的宽度手柄（只在常规模式渲染，紧凑模式不限宽、不挂）。
 *
 * 悬停到列边缘出现细竖条，拖任一侧两侧对称变宽 / 变窄，列保持居中。拖动时用指针捕获
 * （划过 iframe、Monaco 也不丢事件），逐帧只写 CSS 变量；松手才把宽度写进 store（模式切到
 * 「自定义」），和设置页的「自定义宽度」是同一个值。双击恢复默认；可聚焦，←/→ 调宽。
 */
export function ChatColumnResizeHandles() {
  const { t } = useTranslation("chat");
  const overlayRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const [activeEdge, setActiveEdge] = useState<ChatColumnEdge | null>(null);
  // 宽度标签：拖动中显示在本侧；键盘聚焦时显示在聚焦的一侧（只在 focus-visible 时可见）。
  const [label, setLabel] = useState<ColumnHandleLabel | null>(null);
  const visualOf = (edge: ChatColumnEdge): ColumnHandleVisual =>
    activeEdge === null ? "idle" : activeEdge === edge ? "active" : "mirror";
  // 只有自定义档的列宽是一个确定的数；其它档不报 aria-valuenow。
  const valueNow = useThemeStore((s) =>
    s.chatColumnWidth === CHAT_COLUMN_WIDTH_CUSTOM ? s.chatColumnCustomWidthPx : undefined,
  );

  const onPointerDown = (edge: ChatColumnEdge, event: PointerEvent<HTMLDivElement>) => {
    if (event.button > 0) return;
    const measured = measureColumn(overlayRef.current);
    if (!measured) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    trackColumnGripY(overlayRef.current, event.clientY);
    dragRef.current = {
      edge,
      root: measured.root,
      startX: event.clientX,
      startWidth: measured.width,
      availPx: measured.availPx,
      width: null,
    };
    setActiveEdge(edge);
    setLabel(columnHandleLabel(measured.width, measured.availPx));
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    trackColumnGripY(overlayRef.current, event.clientY);
    const drag = dragRef.current;
    if (!drag) return;
    const next = chatColumnDragWidth(
      drag.startWidth,
      drag.startX,
      event.clientX,
      drag.edge,
      drag.availPx,
    );
    if (next === drag.width) return;
    drag.width = next;
    previewColumnWidth(drag.root, next);
    setLabel(columnHandleLabel(next, drag.availPx));
  };

  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    setActiveEdge(null);
    setLabel(null);
    if (drag.width !== null) setChatColumnCustomWidth(drag.width);
  };

  const onFocus = () => {
    if (dragRef.current) return;
    const measured = measureColumn(overlayRef.current);
    setLabel(measured && columnHandleLabel(measured.width, measured.availPx));
  };

  const onBlur = () => {
    if (!dragRef.current) setLabel(null);
  };

  const onKeyDown = (edge: ChatColumnEdge, event: KeyboardEvent<HTMLDivElement>) => {
    const measured = measureColumn(overlayRef.current);
    if (!measured) return;
    const next = chatColumnKeyWidth(event.key, edge, measured.width, measured.availPx);
    if (next === null) return;
    event.preventDefault();
    setChatColumnCustomWidth(next);
    setLabel(columnHandleLabel(next, measured.availPx));
  };

  return (
    <div ref={overlayRef} className={OVERLAY_CLASS} data-testid="chat-column-resize-overlay">
      {CHAT_COLUMN_EDGES.map((edge) => (
        <div
          key={edge}
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={t("columnResize.handle")}
          aria-valuenow={valueNow}
          aria-valuemin={CHAT_COLUMN_CUSTOM_MIN_PX}
          aria-valuemax={CHAT_COLUMN_CUSTOM_MAX_PX}
          title={t("columnResize.handle")}
          data-testid={`chat-column-resize-${edge}`}
          className={`${HANDLE_CLASS} ${HANDLE_EDGE_CLASS[edge]}`}
          onPointerDown={(event) => onPointerDown(edge, event)}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          onDoubleClick={resetChatColumnWidth}
          onWheel={(event) => forwardWheel(overlayRef.current, event)}
          onKeyDown={(event) => onKeyDown(edge, event)}
          onFocus={onFocus}
          onBlur={onBlur}
        >
          <ColumnHandleGrip edge={edge} visual={visualOf(edge)} label={label} />
        </div>
      ))}
    </div>
  );
}
