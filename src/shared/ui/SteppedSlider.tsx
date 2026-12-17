import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

/**
 * 尺寸一律用 px 写在 style 里，不用 rem 档位类：字号滑条一提交就改根字号，rem 尺寸会跟着变，
 * 轨道、节点、滑块、两端「A」会跟着伸缩。「A」的字号是大小示意的字形样本，也写死 px。
 */
const SIZE_PX = {
  /** 轨道两端各留出半个滑块的位置，首尾节点不贴边。 */
  inset: 8,
  row: 24,
  track: 4,
  node: 8,
  thumb: 14,
  /** 两端「A」各占的宽度：字形随字号变，占位不变，轨道宽度就不变。 */
  end: 20,
  /** 节点下方小字那一行的高度：字号调到最大档也放得下，行高不跟着变。 */
  marks: 18,
  /** 两端小号 / 大号「A」的字形大小。 */
  endSmallGlyph: 12,
  endLargeGlyph: 18,
  /** 预览气泡底边到轨道行顶边的距离。 */
  bubbleGap: 6,
  /** 气泡贴边时离边界（浮窗或窗口）的最小距离。 */
  bubbleEdge: 4,
} as const;

const STEPPED_SLIDER_WRAPPER_CLASS = "flex items-center";
const STEPPED_SLIDER_ROOT_CLASS =
  "relative min-w-0 flex-1 cursor-pointer touch-none select-none rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-focus";
const STEPPED_SLIDER_ROW_CLASS = "relative flex items-center";
const STEPPED_SLIDER_TRACK_CLASS = "relative w-full rounded-full bg-surface-active";
/**
 * 水平方向一律用逻辑属性（start / inset-inline-start），整条滑条跟随 `dir`：RTL 下第 0 档在右、
 * 最大档在左，和两端「A」（flex 顺序本来就随 dir 镜像）同侧。居中用的横向位移在 RTL 下反号。
 */
const STEPPED_SLIDER_CENTER_X_CLASS = "-translate-x-1/2 rtl:translate-x-1/2";
const STEPPED_SLIDER_FILL_CLASS = "absolute inset-y-0 start-0 rounded-full bg-brand";
const STEPPED_SLIDER_NODE_CLASS = `absolute top-1/2 ${STEPPED_SLIDER_CENTER_X_CLASS} -translate-y-1/2 rounded-full border-0 p-0`;
const STEPPED_SLIDER_NODE_ON_CLASS = "bg-brand";
const STEPPED_SLIDER_NODE_OFF_CLASS = "bg-line-strong hover:bg-fg-muted";
const STEPPED_SLIDER_THUMB_CLASS = `pointer-events-none absolute top-1/2 ${STEPPED_SLIDER_CENTER_X_CLASS} -translate-y-1/2 rounded-full border-2 border-brand bg-surface shadow-sm`;
const STEPPED_SLIDER_MARKS_CLASS = "relative whitespace-nowrap text-micro text-fg-subtle";
const STEPPED_SLIDER_MARK_CLASS = `absolute top-0 ${STEPPED_SLIDER_CENTER_X_CLASS}`;
const STEPPED_SLIDER_END_CLASS =
  "flex shrink-0 select-none items-center justify-center leading-none text-fg-muted";
/**
 * 预览气泡：外观复用输入框拖拽包裹时的放大镜窗孔（chipDragVisuals 的 LOUPE_CLASS）——
 * 同一套 surface、描边、阴影、圆角和淡入淡出。不接收指针、不进读屏，不抢焦点。
 */
const STEPPED_SLIDER_BUBBLE_ANCHOR_CLASS = `pointer-events-none absolute z-10 ${STEPPED_SLIDER_CENTER_X_CLASS} transition-opacity duration-150 ease-out`;
const STEPPED_SLIDER_BUBBLE_CLASS =
  "flex items-baseline gap-2 whitespace-nowrap rounded-full border border-line bg-user-message px-3 py-1 text-fg shadow-lg";
const STEPPED_SLIDER_BUBBLE_SHOWN_CLASS = "opacity-100";
const STEPPED_SLIDER_BUBBLE_HIDDEN_CLASS = "opacity-0";
/** 气泡不超出带这个属性的最近祖先（例如顶部栏浮窗），也不超出窗口。 */
export const SLIDER_BUBBLE_BOUNDARY_ATTR = "data-slider-bubble-boundary";
/** 键盘调档后气泡停留多久再淡出；淡出本身的时长与 duration-150 对齐。 */
export const SLIDER_BUBBLE_KEYBOARD_MS = 1000;
export const SLIDER_BUBBLE_FADE_MS = 150;
const END_GLYPH = "A";
const PERCENT = 100;
const PAGE_STEP = 3;

const RTL_DIRECTION = "rtl";

/**
 * 键盘一次移动的档数（ARIA slider 惯例）：下退一档、上进一档，PageDown / PageUp 退进三档，
 * 按值大小、不受方向影响；左右箭头按画面方向，LTR 右进左退，RTL 对调。
 */
const KEY_STEP: Record<string, number> = {
  ArrowDown: -1,
  ArrowUp: 1,
  PageDown: -PAGE_STEP,
  PageUp: PAGE_STEP,
};
const ARROW_STEP: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 };

function isRtl(el: Element): boolean {
  return getComputedStyle(el).direction === RTL_DIRECTION;
}

export interface SteppedSliderEnds {
  /** 小号「A」的无障碍名称。 */
  startLabel: string;
  /** 大号「A」的无障碍名称。 */
  endLabel: string;
}

export interface SteppedSliderProps<T> {
  /** 各档取值，从小到大；每档一个节点。 */
  values: readonly T[];
  value: T;
  onChange: (value: T) => void;
  /** 无障碍名称。 */
  label: string;
  /** 读屏念出的当前值，例如「第 4 档 · 默认」。 */
  valueText: (value: T) => string;
  /** 节点下方的小字，例如默认档写「默认」；返回空不写。 */
  nodeLabel?: (value: T, index: number) => string | undefined;
  /** 轨道两端放小号、大号「A」提示，参数是两个「A」的无障碍名称。 */
  ends?: SteppedSliderEnds;
  /** 整体宽度（px）。不传时撑满外层。 */
  widthPx?: number;
  className?: string;
  /**
   * 拖动中只预览、松手才提交：拖动途中手柄和 `onPreviewChange` 跟着指针走，`onChange`
   * 只在 pointerup / pointercancel 调一次（值没变不调）。键盘照常每按一次立即提交。
   * 字号滑条要开：每档都改根字号，拖动途中整页重排，滑条被挤走，档位会来回跳。
   */
  commitOnRelease?: boolean;
  /** 拖动预览值变化时调用；拖动结束（提交或没变）时收到 null。只在 commitOnRelease 下调用。 */
  onPreviewChange?: (value: T | null) => void;
  /**
   * 手柄上方的预览气泡内容（例如用目标字号写的示例字）。拖动 / 按住时显示、跟手柄走，
   * 松手消失；键盘调档后显示约 1 秒再淡出。不传不显示。
   */
  bubble?: (value: T) => ReactNode;
}

type BubbleState = "off" | "shown" | "fading";

/** 一次拖动：pointerdown 时锁定的轨道几何与方向，和这次拖动当前停在的档。 */
interface DragState {
  left: number;
  right: number;
  width: number;
  rtl: boolean;
  index: number;
}

const SCROLLABLE_OVERFLOW = new Set(["auto", "scroll"]);

/** 最近的可纵向滚动的祖先；没有就返回 null（例如顶部栏下拉）。 */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    if (
      SCROLLABLE_OVERFLOW.has(getComputedStyle(node).overflowY) &&
      node.scrollHeight > node.clientHeight
    ) {
      return node;
    }
  }
  return null;
}

/**
 * 提交后让 `el` 停在视口里原来的高度：提交前记下 top，下一帧（新字号已经排好版）量新的
 * top，差值补到最近的滚动容器上。设置页里改字号会让上方的行变高，不补的话松手页面就跳。
 */
function keepInViewAfterCommit(el: HTMLElement | null) {
  if (!el || typeof requestAnimationFrame !== "function") return;
  const before = el.getBoundingClientRect().top;
  requestAnimationFrame(() => {
    if (!el.isConnected) return;
    const delta = el.getBoundingClientRect().top - before;
    if (Math.abs(delta) < 0.5) return;
    const scroller = scrollParent(el);
    if (scroller) scroller.scrollTop += delta;
  });
}

/**
 * 气泡贴边：先量气泡居中在手柄上方时的位置，超出边界（最近的带边界属性的祖先与窗口
 * 取交集）就用 `translate` 横向收回来。只算物理坐标，RTL 不用另算。
 */
function clampBubble(bubble: HTMLElement) {
  bubble.style.transform = "";
  const rect = bubble.getBoundingClientRect();
  const box = bubble.closest(`[${SLIDER_BUBBLE_BOUNDARY_ATTR}]`)?.getBoundingClientRect();
  const minLeft = Math.max(0, box?.left ?? 0) + SIZE_PX.bubbleEdge;
  const maxRight =
    Math.min(window.innerWidth, box?.right ?? window.innerWidth) - SIZE_PX.bubbleEdge;
  let dx = 0;
  if (rect.left < minLeft) dx = minLeft - rect.left;
  else if (rect.right > maxRight) dx = Math.max(minLeft - rect.left, maxRight - rect.right);
  if (dx !== 0) bubble.style.transform = `translateX(${dx}px)`;
}

/** 某档在轨道上的位置（百分比）。只有一档时放在开头。 */
function stepPercent(index: number, count: number): number {
  return count <= 1 ? 0 : (index / (count - 1)) * PERCENT;
}

function square(px: number): CSSProperties {
  return { width: px, height: px };
}

/**
 * 分档滑块：离散刻度，每档一个节点，滑块只停在节点上。可以拖动、点节点（点轨道就近吸附），
 * 键盘左右 / 上下进退一档，PageUp / PageDown 进退三档，Home / End 到两端。整体是一个
 * `role="slider"`，节点不单独进 Tab 序列；两端的「A」放在 slider 外面，读屏单独念名字。
 *
 * 拖动时轨道几何在 pointerdown 锁定，整次拖动都按这个 rect 换算：滑条所在页面在拖动中
 * 重排、滑条被挪走时，光标不动档位就不动，不会形成「改值 → 挪位 → 换档」的反馈。
 */
export function SteppedSlider<T>({
  values,
  value,
  onChange,
  label,
  valueText,
  nodeLabel,
  ends,
  widthPx,
  className,
  commitOnRelease = false,
  onPreviewChange,
  bubble,
}: SteppedSliderProps<T>) {
  const trackRef = useRef<HTMLDivElement>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const bubbleTimerRef = useRef<number | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [bubbleState, setBubbleState] = useState<BubbleState>("off");
  const count = values.length;
  const committed = Math.max(0, values.indexOf(value));
  /** 手柄、填充、读屏值都跟这个走：拖动预览中是预览档，否则是提交的值。 */
  const current = dragIndex ?? committed;
  const last = count - 1;
  const clamp = (index: number) => Math.min(last, Math.max(0, index));

  const select = (index: number) => {
    const next = clamp(index);
    if (next !== committed) onChange(values[next]);
  };

  const clearBubbleTimer = () => {
    if (bubbleTimerRef.current !== null) window.clearTimeout(bubbleTimerRef.current);
    bubbleTimerRef.current = null;
  };
  /** 气泡淡出：先变透明，淡出结束后卸掉。`delay` 是开始淡出前再停多久。 */
  const hideBubble = (delay = 0) => {
    clearBubbleTimer();
    const fade = () => {
      setBubbleState("fading");
      bubbleTimerRef.current = window.setTimeout(() => {
        bubbleTimerRef.current = null;
        setBubbleState("off");
      }, SLIDER_BUBBLE_FADE_MS);
    };
    if (delay > 0) bubbleTimerRef.current = window.setTimeout(fade, delay);
    else fade();
  };
  const showBubble = () => {
    if (!bubble) return;
    clearBubbleTimer();
    setBubbleState("shown");
  };
  useEffect(() => clearBubbleTimer, []);

  // 气泡跟着手柄走；每次换档或显示时重新贴边。
  useLayoutEffect(() => {
    if (bubbleState !== "off" && bubbleRef.current) clampBubble(bubbleRef.current);
  }, [bubbleState, current]);

  /** 按锁定的轨道几何把指针位置换算成最近的一档：LTR 从左缘量，RTL 从右缘量。 */
  const indexAt = (drag: DragState, clientX: number) => {
    const offset = drag.rtl ? drag.right - clientX : clientX - drag.left;
    return clamp(Math.round((offset / drag.width) * last));
  };

  /** 拖动到某一档：预览模式只改本地预览值，否则立即提交。 */
  const dragTo = (drag: DragState, clientX: number) => {
    const index = indexAt(drag, clientX);
    if (!commitOnRelease) {
      select(index);
      return;
    }
    if (index === drag.index) return;
    drag.index = index;
    setDragIndex(index);
    onPreviewChange?.(values[index]);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.currentTarget.focus();
    // 轨道还没有尺寸（未布局）或只有一档时不进拖动。
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || count <= 1) return;
    const drag: DragState = {
      left: rect.left,
      right: rect.left + rect.width,
      width: rect.width,
      rtl: isRtl(event.currentTarget),
      index: committed,
    };
    dragRef.current = drag;
    // 按住即进入预览：气泡立刻出现在当前档上方。
    if (commitOnRelease) setDragIndex(committed);
    showBubble();
    dragTo(drag, event.clientX);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (drag && event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      dragTo(drag, event.clientX);
    }
  };

  /**
   * 拖动结束：pointerup 与 pointercancel 同一语义，都提交手柄当前停的档（看到哪档就是哪档），
   * 值没变不提交。
   */
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag && bubble) hideBubble();
    if (!drag || !commitOnRelease) return;
    setDragIndex(null);
    onPreviewChange?.(null);
    if (drag.index === committed) return;
    keepInViewAfterCommit(event.currentTarget);
    onChange(values[drag.index]);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    let target: number | null = null;
    if (event.key in KEY_STEP) target = current + KEY_STEP[event.key];
    else if (event.key in ARROW_STEP) {
      const step = ARROW_STEP[event.key];
      target = current + (isRtl(event.currentTarget) ? -step : step);
    } else if (event.key === "Home") target = 0;
    else if (event.key === "End") target = last;
    if (target === null) return;
    event.preventDefault();
    select(target);
    if (bubble && !dragRef.current) {
      showBubble();
      hideBubble(SLIDER_BUBBLE_KEYBOARD_MS);
    }
  };

  const marks = nodeLabel
    ? values.flatMap((step, index) => {
        const text = nodeLabel(step, index);
        return text ? [{ index, text }] : [];
      })
    : [];
  const thumbPercent = stepPercent(current, count);
  const slider = (
    <div
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-orientation="horizontal"
      aria-valuemin={0}
      aria-valuemax={last}
      aria-valuenow={current}
      aria-valuetext={valueText(values[current])}
      className={STEPPED_SLIDER_ROOT_CLASS}
      style={{ paddingInlineStart: SIZE_PX.inset, paddingInlineEnd: SIZE_PX.inset }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onKeyDown}
    >
      <div ref={trackRef} className={STEPPED_SLIDER_ROW_CLASS} style={{ height: SIZE_PX.row }}>
        <div className={STEPPED_SLIDER_TRACK_CLASS} style={{ height: SIZE_PX.track }}>
          <div className={STEPPED_SLIDER_FILL_CLASS} style={{ width: `${thumbPercent}%` }} />
          {values.map((step, index) => (
            <span
              key={String(step)}
              data-slider-node={index}
              data-active={index <= current ? "true" : undefined}
              aria-hidden="true"
              className={`${STEPPED_SLIDER_NODE_CLASS} ${
                index <= current ? STEPPED_SLIDER_NODE_ON_CLASS : STEPPED_SLIDER_NODE_OFF_CLASS
              }`}
              style={{
                ...square(SIZE_PX.node),
                insetInlineStart: `${stepPercent(index, count)}%`,
              }}
              onClick={() => select(index)}
            />
          ))}
          <span
            className={STEPPED_SLIDER_THUMB_CLASS}
            data-slider-thumb=""
            style={{ ...square(SIZE_PX.thumb), insetInlineStart: `${thumbPercent}%` }}
          />
        </div>
        {bubble && bubbleState !== "off" ? (
          <div
            aria-hidden="true"
            data-slider-bubble={bubbleState}
            className={`${STEPPED_SLIDER_BUBBLE_ANCHOR_CLASS} ${
              bubbleState === "shown"
                ? STEPPED_SLIDER_BUBBLE_SHOWN_CLASS
                : STEPPED_SLIDER_BUBBLE_HIDDEN_CLASS
            }`}
            style={{
              insetInlineStart: `${thumbPercent}%`,
              bottom: SIZE_PX.row + SIZE_PX.bubbleGap,
            }}
          >
            {/* 外层负责居中在手柄上方，内层负责贴边位移，两个 transform 互不覆盖。 */}
            <div ref={bubbleRef} data-slider-bubble-body="" className={STEPPED_SLIDER_BUBBLE_CLASS}>
              {bubble(values[current])}
            </div>
          </div>
        ) : null}
      </div>
      {marks.length > 0 ? (
        <div
          className={STEPPED_SLIDER_MARKS_CLASS}
          style={{ height: SIZE_PX.marks, lineHeight: `${SIZE_PX.marks}px` }}
          aria-hidden="true"
        >
          {marks.map((mark) => (
            <span
              key={mark.index}
              data-slider-mark={mark.index}
              className={STEPPED_SLIDER_MARK_CLASS}
              style={{ insetInlineStart: `${stepPercent(mark.index, count)}%` }}
            >
              {mark.text}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );

  const width = widthPx === undefined ? undefined : { width: widthPx };
  if (!ends) {
    return (
      <div className={`${STEPPED_SLIDER_WRAPPER_CLASS} w-full ${className ?? ""}`} style={width}>
        {slider}
      </div>
    );
  }
  // 「A」与轨道同一行垂直居中：节点下方有小字时，「A」只占轨道那一行的高度。
  return (
    <div className={`${STEPPED_SLIDER_WRAPPER_CLASS} items-start ${className ?? ""}`} style={width}>
      <span
        role="img"
        aria-label={ends.startLabel}
        className={STEPPED_SLIDER_END_CLASS}
        style={{ width: SIZE_PX.end, height: SIZE_PX.row, fontSize: SIZE_PX.endSmallGlyph }}
      >
        {END_GLYPH}
      </span>
      {slider}
      <span
        role="img"
        aria-label={ends.endLabel}
        className={STEPPED_SLIDER_END_CLASS}
        style={{ width: SIZE_PX.end, height: SIZE_PX.row, fontSize: SIZE_PX.endLargeGlyph }}
      >
        {END_GLYPH}
      </span>
    </div>
  );
}
