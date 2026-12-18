import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import {
  DOCK_BUBBLE_BODY_MAX_HEIGHT,
  DOCK_BUBBLE_BODY_MAX_HEIGHT_BY_KIND,
  DOCK_CHIP_ACTION_INSET,
  DOCK_CHIP_ATTENTION_CLASS,
  DOCK_CHIP_ATTENTION_ICON_CLASS,
  DOCK_CHIP_ATTENTION_TONE,
  DOCK_CHIP_FLASH_CLASS,
  DOCK_CHIP_RESERVED_CLASS,
  DOCK_CHIP_SEGMENT_TONE,
  DOCK_CHIP_HEIGHT,
  DOCK_CHIP_ICON_GAP,
  DOCK_CHIP_KIND_LABEL_KEY,
  DOCK_CHIP_PAD,
  DOCK_COLOR_TRANSITION_CLASS,
  DOCK_FADE_TRANSITION_CLASS,
  DOCK_STRETCH_TRANSITION_CLASS,
  type DockChipKind,
} from "./constants";
import { DockBubble, type DockBubbleHeader } from "./DockBubble";
import { useDockHost } from "./dockHostContext";
import { placeBubble } from "./bubblePlacement";
import { fitChip, FIT_ALL } from "./dockLayout";
import { useChipMetrics } from "./useChipMetrics";
import { useDockDismiss } from "./useDockDismiss";

/** 胶囊里的一段。第一段是标题；secondary 的段可以露半截（右端渐隐），其余整段显示或整段藏起。 */
export interface DockChipSegment {
  id: string;
  content: ReactNode;
  secondary?: boolean;
  /** 覆盖默认颜色（标题 fg-secondary、计数 fg-muted、次要 fg-subtle），如报错用 text-danger。 */
  className?: string;
  title?: string;
}

export interface DockChipProps {
  kind: DockChipKind;
  /** 14px 图标。 */
  icon: ReactNode;
  /** 运行中的类型图标用 info 色。 */
  running?: boolean;
  segments: readonly DockChipSegment[];
  /** 胶囊够宽时露在右端的操作；泡泡打开时改放在泡泡表头。 */
  quickActions?: ReactNode;
  /** 泡泡表头；actions 不给时用 quickActions。 */
  bubble: DockBubbleHeader;
  /** 泡泡明细。 */
  children?: ReactNode;
  testId?: string;
  /** 受控开合（如正文里的锚点也能打开计划泡泡）。 */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** 状态变化要读屏播报（role="status"）。 */
  live?: boolean;
  /** 醒目提醒（待确认）：琥珀淡底 + 描边，和其他灰底胶囊区分开。 */
  attention?: boolean;
  /** 每次变大就闪一轮光晕；0 不闪。只在 attention 时生效。 */
  flashKey?: number;
  /** 只占位、不显示（不可见、不可点、读屏跳过）。 */
  reserved?: boolean;
  /** 已处理完的提示态：照常显示、占着原位，但不可点、不弹泡泡。 */
  settled?: boolean;
}

const WRAPPER_MEASURED_CLASS = "absolute";
const WRAPPER_FLOW_CLASS = "relative w-full";
const CHIP_CLASS =
  "flex w-full min-w-0 items-center rounded-full text-left text-caption tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-focus";
const OUTLINE_CLASS = "ring-[1.5px] ring-chat-surface";
const SEGMENT_CLASS = "inline-flex flex-none items-center whitespace-nowrap";

/**
 * 停靠条里的一个胶囊：图标 + 分段内容 + 快捷操作，点击在上方弹出泡泡（明细 + 全部操作）。
 * 在 DockChipHost 里时由宿主给出位置并按可见宽度截断；单独渲染时按普通流铺满、内容全部露出。
 */
export function DockChip({
  kind,
  icon,
  running = false,
  segments,
  quickActions,
  bubble,
  children,
  testId,
  open,
  onOpenChange,
  live = false,
  attention = false,
  flashKey = 0,
  reserved = false,
  settled = false,
}: DockChipProps) {
  const { t } = useTranslation("chat");
  const host = useDockHost();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const mainRef = useRef<HTMLSpanElement | null>(null);
  const quickRef = useRef<HTMLSpanElement | null>(null);
  const labelId = useId();
  const mainId = useId();
  const bubbleId = useId();
  const [localOpen, setLocalOpen] = useState(false);
  const controlled = open !== undefined;

  const register = host?.register;
  const unregister = host?.unregister;
  useLayoutEffect(() => {
    if (!register || !unregister) return;
    register(kind);
    return () => unregister(kind);
  }, [kind, register, unregister]);
  const setReserved = host?.setReserved;
  useLayoutEffect(() => setReserved?.(kind, reserved), [kind, reserved, setReserved]);
  const metrics = useChipMetrics(
    kind,
    host,
    mainRef,
    quickRef,
    segments.map((segment) => segment.secondary === true),
  );

  const isOpen = host ? host.openKind === kind : controlled ? open : localOpen;
  const setHostOpen = host?.setOpen;
  // 受控：外部要求打开时交给宿主（顺带关掉别的泡泡）；宿主那边开合变了再回报外部。
  useLayoutEffect(() => {
    if (!controlled || !setHostOpen) return;
    if (open) setHostOpen(kind);
  }, [controlled, open, kind, setHostOpen]);
  const prevOpenRef = useRef(isOpen);
  useEffect(() => {
    if (prevOpenRef.current === isOpen) return;
    prevOpenRef.current = isOpen;
    if (controlled && host && open !== isOpen) onOpenChange?.(isOpen);
  }, [isOpen, controlled, host, open, onOpenChange]);

  const setOpenState = useCallback(
    (next: boolean) => {
      if (host) host.setOpen(next ? kind : null);
      else if (!controlled) setLocalOpen(next);
      if (controlled && !host) onOpenChange?.(next);
    },
    [host, kind, controlled, onOpenChange],
  );
  useDockDismiss(isOpen, rootRef, (reason) => {
    setOpenState(false);
    if (reason === "escape") chipRef.current?.focus({ preventScroll: true });
  });

  const slot = host?.slotOf(kind);
  const fit = slot ? fitChip(metrics, slot.visible) : FIT_ALL;
  const showQuick = Boolean(quickActions) && !isOpen;
  const quickVisible = showQuick && fit.showAction;
  const idleIcon = attention
    ? DOCK_CHIP_ATTENTION_ICON_CLASS
    : running
      ? "text-info"
      : "text-fg-muted";
  const iconTone = isOpen && !attention ? "text-chat-selected-fg" : idleIcon;
  const chipTone = attention
    ? DOCK_CHIP_ATTENTION_CLASS
    : isOpen
      ? "bg-chat-selected"
      : slot?.hovered
        ? "bg-chat-hover"
        : "bg-chat-composer hover:bg-chat-hover";
  const segmentTone = (index: number, secondary: boolean | undefined) =>
    attention
      ? index === 0
        ? DOCK_CHIP_ATTENTION_TONE.title
        : DOCK_CHIP_ATTENTION_TONE.other
      : index === 0
        ? DOCK_CHIP_SEGMENT_TONE.title
        : secondary
          ? DOCK_CHIP_SEGMENT_TONE.secondary
          : DOCK_CHIP_SEGMENT_TONE.meta;
  const kindLabel = t(DOCK_CHIP_KIND_LABEL_KEY[kind]);
  const bubblePlace = slot ? placeBubble(kind, host?.width ?? 0, slot.left, slot.width) : null;
  const fallbackBubble = placeBubble(kind, 0, 0, 0);
  // 只因对话列变宽变窄时不过渡：和输入框同一帧跟上。
  const stretchClass = host?.animate === false ? "" : DOCK_STRETCH_TRANSITION_CLASS;

  return (
    <div
      ref={rootRef}
      data-testid={testId}
      data-dock-kind={kind}
      className={`${slot ? `${WRAPPER_MEASURED_CLASS} ${stretchClass}` : WRAPPER_FLOW_CLASS} ${
        reserved ? DOCK_CHIP_RESERVED_CLASS : ""
      }`}
      {...(reserved ? { inert: true, "aria-hidden": true } : settled ? { inert: true } : {})}
      style={
        slot
          ? { left: slot.left, top: slot.top, width: slot.width, zIndex: slot.zIndex }
          : undefined
      }
      onMouseEnter={() => host?.setHover(kind)}
      {...(live ? { role: "status", "aria-live": "polite" as const } : {})}
    >
      {attention && flashKey > 0 && (
        <span
          key={flashKey}
          aria-hidden
          className={DOCK_CHIP_FLASH_CLASS}
          style={{ height: DOCK_CHIP_HEIGHT }}
        />
      )}
      <button
        ref={chipRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls={isOpen ? bubbleId : undefined}
        aria-labelledby={`${labelId} ${mainId}`}
        onClick={() => setOpenState(!isOpen)}
        onFocus={() => host?.setHover(kind)}
        onBlur={() => {
          if (!rootRef.current?.matches(":hover")) host?.setHover(null);
        }}
        className={`${CHIP_CLASS} ${chipTone} ${DOCK_COLOR_TRANSITION_CLASS} ${
          slot?.outlined && !isOpen ? OUTLINE_CLASS : ""
        }`}
        style={{
          height: DOCK_CHIP_HEIGHT,
          paddingLeft: DOCK_CHIP_PAD,
          paddingRight: DOCK_CHIP_PAD,
          gap: DOCK_CHIP_ICON_GAP,
        }}
      >
        <span id={labelId} className="sr-only">
          {kindLabel}
        </span>
        <span className={`flex shrink-0 ${iconTone} ${DOCK_COLOR_TRANSITION_CLASS}`}>{icon}</span>
        <span
          ref={mainRef}
          id={mainId}
          className={`flex min-w-0 flex-1 items-center overflow-hidden ${DOCK_FADE_TRANSITION_CLASS} ${
            fit.clip ? "sd-dockFadeEnd" : ""
          } ${fit.iconOnly ? "opacity-0" : ""}`}
          style={{
            gap: DOCK_CHIP_ICON_GAP,
            maxWidth: fit.showAction && showQuick ? (fit.mainMaxWidth ?? undefined) : undefined,
          }}
        >
          {segments.map((segment, index) => (
            <span
              key={segment.id}
              data-dock-segment=""
              title={segment.title}
              className={`${SEGMENT_CLASS} ${DOCK_FADE_TRANSITION_CLASS} ${
                segment.className ?? segmentTone(index, segment.secondary)
              } ${fit.cut[index] ? "opacity-0" : ""}`}
            >
              {segment.content}
            </span>
          ))}
        </span>
      </button>
      {showQuick && (
        <span
          ref={quickRef}
          className={`absolute flex items-center gap-1 ${DOCK_FADE_TRANSITION_CLASS} ${
            quickVisible ? "" : "pointer-events-none opacity-0"
          }`}
          style={{ right: DOCK_CHIP_ACTION_INSET, top: DOCK_CHIP_ACTION_INSET }}
          {...(quickVisible ? {} : { inert: true })}
        >
          {quickActions}
        </span>
      )}
      {isOpen && (
        <DockBubble
          id={bubbleId}
          label={kindLabel}
          icon={icon}
          iconClassName={idleIcon}
          bodyMaxHeight={DOCK_BUBBLE_BODY_MAX_HEIGHT_BY_KIND[kind] ?? DOCK_BUBBLE_BODY_MAX_HEIGHT}
          header={{ ...bubble, actions: bubble.actions ?? quickActions }}
          offsetLeft={bubblePlace && slot ? bubblePlace.left - slot.left : 0}
          width={bubblePlace?.width ?? fallbackBubble.width}
          arrowLeft={bubblePlace?.arrowLeft ?? fallbackBubble.arrowLeft}
        >
          {children}
        </DockBubble>
      )}
    </div>
  );
}
