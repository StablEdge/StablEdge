import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { CornerDownRight } from "../../../shared/ui/icons";
import { DOCK_CHIP_ICON_SIZE, DOCK_TIP_DELAY_MS, DOCK_TIP_OFFSET } from "./constants";
import { useDockHost } from "./dockHostContext";

export interface DockTipProps {
  label: string;
  children: ReactNode;
  /** 自己就是一个可聚焦的说明图标（如 ↳）：带 role="img" 和 aria-label，读屏能读到。 */
  asIcon?: boolean;
  /** 放在胶囊按钮里时不能再单独聚焦（按钮里嵌可聚焦元素读屏和键盘都会乱），只靠悬停。 */
  focusable?: boolean;
  className?: string;
}

type TipPosition = { left: number; top: number } | null;

const TIP_CLASS =
  "sd-dockTip pointer-events-none absolute z-30 whitespace-nowrap rounded-chat-panel border border-line-hairline bg-surface-overlay px-2 py-1 text-caption font-normal text-fg shadow-tooltip";
const TIP_INLINE_CLASS = "bottom-full left-0";

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

/**
 * 停靠条里的轻提示：悬停 250ms 后在目标上方 6px 处出现，离开即消失；键盘聚焦时立即出现。
 * 胶囊内容区要裁掉溢出（截断渐隐），所以有宿主时 tooltip 挂到停靠条根节点上、按目标位置摆放，
 * 并水平夹在停靠条以内。
 */
export function DockTip({
  label,
  children,
  asIcon = false,
  focusable = true,
  className = "",
}: DockTipProps) {
  const host = useDockHost();
  const [shown, setShown] = useState(false);
  const [position, setPosition] = useState<TipPosition>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const tipRef = useRef<HTMLSpanElement | null>(null);
  const hostEl = host?.hostRef.current ?? null;

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  useLayoutEffect(() => {
    if (!shown || !hostEl) {
      setPosition(null);
      return;
    }
    const anchor = anchorRef.current?.getBoundingClientRect();
    const tip = tipRef.current;
    if (!anchor || !tip) return;
    const bounds = hostEl.getBoundingClientRect();
    const centered = anchor.left + anchor.width / 2 - bounds.left - tip.offsetWidth / 2;
    setPosition({
      left: clamp(centered, 0, Math.max(0, bounds.width - tip.offsetWidth)),
      top: anchor.top - bounds.top - tip.offsetHeight - DOCK_TIP_OFFSET,
    });
  }, [shown, hostEl]);

  const showLater = () => {
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setShown(true), DOCK_TIP_DELAY_MS);
  };
  const showNow = () => {
    window.clearTimeout(timerRef.current);
    setShown(true);
  };
  const hide = () => {
    window.clearTimeout(timerRef.current);
    setShown(false);
  };
  const iconProps = asIcon
    ? { role: "img", "aria-label": label, ...(focusable ? { tabIndex: 0 } : {}) }
    : {};
  const tip = shown ? (
    <span
      ref={tipRef}
      role="tooltip"
      className={`${TIP_CLASS} ${hostEl ? "" : TIP_INLINE_CLASS}`}
      style={
        hostEl
          ? {
              left: position?.left ?? 0,
              top: position?.top ?? 0,
              visibility: position ? "visible" : "hidden",
            }
          : { marginBottom: DOCK_TIP_OFFSET }
      }
    >
      {label}
    </span>
  ) : null;

  return (
    <span
      ref={anchorRef}
      className={`relative inline-flex shrink-0 ${className}`}
      onMouseEnter={showLater}
      onMouseLeave={hide}
      onFocus={showNow}
      onBlur={hide}
      {...iconProps}
    >
      {children}
      {tip && hostEl ? createPortal(tip, hostEl) : tip}
    </span>
  );
}

export interface DockAutoResumeIconProps {
  /** 胶囊按钮里的那个不可聚焦；泡泡表头里的可以。 */
  focusable?: boolean;
}

/** 「完成后自动继续」：只放一个 ↳ 图标，说明在 tooltip 里。 */
export function DockAutoResumeIcon({ focusable = true }: DockAutoResumeIconProps) {
  const { t } = useTranslation("chat");
  return (
    <DockTip
      asIcon
      focusable={focusable}
      label={t("worker.bg.autoResume")}
      className="cursor-help text-fg-subtle hover:text-fg-secondary"
    >
      <CornerDownRight size={DOCK_CHIP_ICON_SIZE} aria-hidden />
    </DockTip>
  );
}
