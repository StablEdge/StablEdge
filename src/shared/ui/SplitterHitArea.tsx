import {
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  SPLITTER_BAR_HEIGHT_PX,
  SPLITTER_BAR_WIDTH_REM,
  SPLITTER_DATA_ATTR,
  SPLITTER_LINE_PX,
  SPLITTER_PLACEMENT,
  splitterHitStartCss,
  splitterHitThicknessCss,
  type SplitterPlacement,
} from "./splitterMetrics";

/** vertical = 竖分界线（左右拖）；horizontal = 横分界线（上下拖）。 */
export type SplitterOrientation = "vertical" | "horizontal";

const PRIMARY_BUTTON = 0;
const HALF = 2;
const BAR_CLASS =
  "pointer-events-none absolute rounded-full bg-brand-500/70 opacity-0 transition-opacity group-hover:opacity-100 group-active:opacity-100 group-focus-visible:opacity-100";
const LINE_CLASS = "pointer-events-none absolute bg-line";

type PassThroughProps = Omit<
  HTMLAttributes<HTMLDivElement>,
  "className" | "style" | "children" | "onMouseMove" | "onMouseLeave"
>;

export interface SplitterHitAreaProps extends PassThroughProps {
  orientation: SplitterOrientation;
  /**
   * `AFTER`：贴在分界线后一侧，本组件按 `boundary` 自己定位（绝对定位）；
   * `GAP`：填满调用方给的缝，位置和尺寸全由 `className` / `style` 决定。
   */
  placement: SplitterPlacement;
  /** `AFTER`：分界线在定位上下文里的位置（CSS 长度），默认 0。 */
  boundary?: string;
  /**
   * `AFTER`：竖分界线默认按书写方向（`inset-inline-start`）定位；调用方按
   * `getBoundingClientRect` 量出物理坐标时传 true，改用 `left`。
   */
  physical?: boolean;
  /** 在分界线（`GAP` 为缝的中线）上画常驻 1px 边线。 */
  showLine?: boolean;
  className?: string;
  /** 交叉轴的位置与长度（如 top / height），`GAP` 摆法下还包括缝本身的位置和尺寸。 */
  style?: CSSProperties;
  /** 拖动时的角标等附加内容。 */
  children?: ReactNode;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/** 主轴（垂直于分界线）上的起点属性与尺寸属性。 */
function mainAxis(vertical: boolean, physical: boolean) {
  if (!vertical) return { start: "top", size: "height" } as const;
  return { start: physical ? "left" : "insetInlineStart", size: "width" } as const;
}

/**
 * 所有拖动分隔条共用的热区：光标样式、按下时捕获指针、跟随光标的悬停短条都在这里。
 *
 * 热区只有两种摆法（见 `SPLITTER_PLACEMENT`），贴分界线的一律只占后一侧
 * `SPLITTER_HIT_AFTER_REM`，前一块贴边的滚动条整条留给滚动条。
 */
export function SplitterHitArea({
  orientation,
  placement,
  boundary = "0px",
  physical = false,
  showLine = false,
  className = "",
  style,
  children,
  onPointerDown,
  ...rest
}: SplitterHitAreaProps) {
  const ref = useRef<HTMLDivElement>(null);
  // null 表示未悬停 → 短条居中；数值为跟随光标后沿分界线方向的像素偏移。
  const [barOffset, setBarOffset] = useState<number | null>(null);
  const vertical = orientation === "vertical";
  const after = placement === SPLITTER_PLACEMENT.AFTER;
  const axis = mainAxis(vertical, physical);

  const onMouseMove = (e: MouseEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pos = vertical ? e.clientY - rect.top : e.clientX - rect.left;
    const extent = vertical ? rect.height : rect.width;
    setBarOffset(clamp(pos - SPLITTER_BAR_HEIGHT_PX / HALF, 0, extent - SPLITTER_BAR_HEIGHT_PX));
  };

  /**
   * 指针捕获必须在按下的这一刻拿到：分栏里可能是 iframe（插件工作区）、内嵌网页或 xterm
   * 画布，拖拽一旦划过它们，`pointermove` 就被接走，分隔条卡在半路。捕获之后事件仍会从
   * 本元素冒泡到 window，上层监听 window 的拖拽逻辑不受影响。
   */
  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button === PRIMARY_BUTTON) e.currentTarget.setPointerCapture?.(e.pointerId);
    onPointerDown?.(e);
  };

  const hitStart = after ? splitterHitStartCss(boundary) : undefined;
  const hitStyle: CSSProperties = after
    ? { [axis.start]: hitStart, [axis.size]: splitterHitThicknessCss() }
    : {};
  const onBoundary = (thickness: string) =>
    after ? `calc(${thickness} / -${HALF})` : `calc(50% - ${thickness} / ${HALF})`;
  const crossStart = vertical ? "top" : "left";
  const barStyle: CSSProperties = {
    [axis.start]: onBoundary(`${SPLITTER_BAR_WIDTH_REM}rem`),
    [axis.size]: `${SPLITTER_BAR_WIDTH_REM}rem`,
    [vertical ? "height" : "width"]: SPLITTER_BAR_HEIGHT_PX,
    [crossStart]: barOffset === null ? `calc(50% - ${SPLITTER_BAR_HEIGHT_PX / HALF}px)` : barOffset,
  };
  const lineStyle: CSSProperties = {
    [axis.start]: onBoundary(`${SPLITTER_LINE_PX}px`),
    [axis.size]: SPLITTER_LINE_PX,
  };
  const crossFill = vertical ? "inset-y-0" : "inset-x-0";
  const cursor = vertical ? "cursor-col-resize" : "cursor-row-resize";

  return (
    <div
      {...rest}
      ref={ref}
      {...{
        [SPLITTER_DATA_ATTR.PLACEMENT]: placement,
        [SPLITTER_DATA_ATTR.HIT_START]: hitStart,
      }}
      onPointerDown={handlePointerDown}
      onMouseMove={onMouseMove}
      onMouseLeave={() => setBarOffset(null)}
      className={`group touch-none ${cursor} ${after ? `absolute ${crossFill}` : ""} ${className}`}
      style={{ ...hitStyle, ...style }}
    >
      {showLine && (
        <span aria-hidden="true" className={`${LINE_CLASS} ${crossFill}`} style={lineStyle} />
      )}
      <span aria-hidden="true" className={BAR_CLASS} style={barStyle} />
      {children}
    </div>
  );
}
