import { Popover, type PopoverProps } from "antd";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type CSSProperties,
  type RefObject,
} from "react";
import { useOverlayBrowserAvoidance } from "./browserAvoidance";
import {
  overlayMaxWidthWithin,
  overlayPanelBounds,
  resolveOverlayPanel,
  type OverlayWithin,
} from "./panelBoundary";

export interface PopoverShellProps extends PopoverProps {
  /**
   * `"panel"`：宽度不超出触发按钮所属面板（`data-overlay-panel`）在对齐方向上的空间，
   * 太窄就缩宽、内容换行或滚动。内容里写死宽度的，要配 `maxWidth: "100%"` 才能跟着缩。
   */
  within?: OverlayWithin;
}

/** antd 的 TooltipRef（根入口没导出）：`nativeElement` 是触发元素，`popupElement` 是弹出层。 */
type TooltipRef = ComponentRef<typeof Popover>;

/** antd 收起动画一般 100~200ms；afterOpenChange 没回调时（例如中途卸载重挂）兜底放开。 */
const EXIT_FALLBACK_MS = 400;

/** 打开期间面板、窗口尺寸一变就重算宽度上限。 */
function usePanelMaxWidth(
  enabled: boolean,
  tooltipRef: RefObject<TooltipRef | null>,
  placement: PopoverProps["placement"],
): number | null {
  const [maxWidth, setMaxWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!enabled) return undefined;
    const trigger = tooltipRef.current?.nativeElement ?? null;
    if (!trigger) return undefined;
    const measure = () => {
      const anchor = trigger.getBoundingClientRect();
      const next = overlayMaxWidthWithin(placement, anchor, overlayPanelBounds(trigger));
      setMaxWidth((prev) => (prev === next ? prev : next));
    };
    measure();
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    const panel = resolveOverlayPanel(trigger);
    if (panel) observer?.observe(panel);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [enabled, tooltipRef, placement]);
  return enabled ? maxWidth : null;
}

/**
 * antd `Popover` 的唯一入口：
 * - `within="panel"` 时宽度限制在所属面板内（主修法，正常情况碰不到内置浏览器）；
 * - 面板真压到浏览器时浏览器才让位（兜底，见 `browserAvoidance`），收起动画播完再恢复。
 * 受控、非受控（悬停 / 点击由 antd 自己开合）都按实际开合状态算。其余 props 原样透传。
 */
export function PopoverShell({
  open,
  onOpenChange,
  afterOpenChange,
  within,
  styles,
  placement,
  ...rest
}: PopoverShellProps) {
  const [innerOpen, setInnerOpen] = useState(false);
  const isOpen = open ?? innerOpen;
  const tooltipRef = useRef<TooltipRef | null>(null);

  // 从开到关的那一次渲染就进入「收起中」，不能等 effect：中间隔一帧会先恢复再挂起，浏览器闪一下。
  const [prevOpen, setPrevOpen] = useState(isOpen);
  const [closing, setClosing] = useState(false);
  const justClosed = prevOpen && !isOpen;
  if (prevOpen !== isOpen) {
    setPrevOpen(isOpen);
    setClosing(!isOpen);
  }

  useEffect(() => {
    if (!closing) return undefined;
    const timer = window.setTimeout(() => setClosing(false), EXIT_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [closing]);

  // antd 的弹出元素在 ref 上随取随用（关着时可能还没挂上）。
  const popupRef = useMemo<RefObject<Element | null>>(
    () => ({
      get current() {
        return tooltipRef.current?.popupElement ?? null;
      },
    }),
    [],
  );
  useOverlayBrowserAvoidance(isOpen || closing || justClosed, { overlayRef: popupRef });

  const maxWidth = usePanelMaxWidth(within === "panel" && isOpen, tooltipRef, placement);
  const mergedStyles = useMemo(() => {
    if (maxWidth === null || typeof styles === "function") return styles;
    const root: CSSProperties = { ...styles?.root, maxWidth };
    return { ...styles, root };
  }, [maxWidth, styles]);

  return (
    <Popover
      {...rest}
      ref={tooltipRef}
      placement={placement}
      styles={mergedStyles}
      open={isOpen}
      onOpenChange={(next) => {
        if (open === undefined) setInnerOpen(next);
        onOpenChange?.(next);
      }}
      afterOpenChange={(next) => {
        if (!next) setClosing(false);
        afterOpenChange?.(next);
      }}
    />
  );
}
