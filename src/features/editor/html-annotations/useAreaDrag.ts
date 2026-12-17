/**
 * 注释模式下的拖拽框选。框以**页面坐标**记录（iframe 视口坐标加滚动量），拖拽中滚轮照常
 * 转发给 iframe，滚动后框会跟着继续拉大。
 *
 * - pointerdown（主键）：记下起点；pointermove 超过 `AREA_DRAG_THRESHOLD_PX` 才进入拖拽。
 * - pointerup：拖拽中且框的宽高都不小于 `AREA_MIN_SIZE_PX` 时算一次框选，并吞掉紧随的那次
 *   click（不再触发点选）；否则当作点击，走原来的点选路径。
 * - `cancel()`（Esc）：取消正在进行的拖拽，同样吞掉随后的 click。
 *
 * 覆盖层坐标按覆盖层自身的缩放（外接宽度 / 布局宽度）换算成 iframe 的 CSS 像素。
 */
import { useCallback, useRef, useState, type PointerEvent, type RefObject } from "react";
import { AREA_DRAG_THRESHOLD_PX, AREA_MIN_SIZE_PX, PRIMARY_POINTER_BUTTON } from "./constants";
import type { BoxRect } from "./geometry";
import { frameScale, frameScroll } from "./shotRegion";

interface Point {
  x: number;
  y: number;
}

export interface AreaDrag {
  /** 正在拖出的框（iframe 视口坐标）；没在拖为 null。 */
  draft: BoxRect | null;
  onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  /** 返回 true 表示这次移动属于拖拽（调用方不再更新悬停高亮）。 */
  onPointerMove: (event: PointerEvent<HTMLElement>) => boolean;
  onPointerUp: (event: PointerEvent<HTMLElement>) => void;
  onPointerCancel: () => void;
  /** click 到来时调用：刚结束（或取消）了一次拖拽就返回 true，调用方忽略这次 click。 */
  consumeClick: () => boolean;
  /** 取消正在进行的拖拽；确实在拖时返回 true。 */
  cancel: () => boolean;
}

export interface AreaDragOptions {
  enabled: boolean;
  /** 框选完成：`region` 为页面坐标。 */
  onArea: (region: BoxRect) => void;
}

/** 两点围成的框（宽高非负）。 */
export function boxBetween(a: Point, b: Point): BoxRect {
  return {
    left: Math.min(a.x, b.x),
    top: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}

/** 指针 → 覆盖层（= iframe 视口）坐标。 */
function localPoint(event: PointerEvent<HTMLElement>): Point {
  const overlay = event.currentTarget;
  const rect = overlay.getBoundingClientRect();
  const scale = frameScale(overlay);
  return { x: (event.clientX - rect.left) / scale, y: (event.clientY - rect.top) / scale };
}

export function useAreaDrag(
  iframeRef: RefObject<HTMLIFrameElement | null>,
  { enabled, onArea }: AreaDragOptions,
): AreaDrag {
  const startRef = useRef<Point | null>(null);
  const draggingRef = useRef(false);
  const suppressClickRef = useRef(false);
  /** 当前指针（覆盖层坐标）；只在拖拽中有值，驱动重绘。 */
  const [pointer, setPointer] = useState<Point | null>(null);

  const toPage = useCallback(
    (point: Point): Point => {
      const scroll = frameScroll(iframeRef.current);
      return { x: point.x + scroll.x, y: point.y + scroll.y };
    },
    [iframeRef],
  );

  const reset = useCallback(() => {
    startRef.current = null;
    draggingRef.current = false;
    setPointer(null);
  }, []);

  const onPointerDown = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      suppressClickRef.current = false;
      if (!enabled || event.button !== PRIMARY_POINTER_BUTTON) return;
      startRef.current = toPage(localPoint(event));
      draggingRef.current = false;
      const overlay = event.currentTarget;
      if (typeof overlay.setPointerCapture === "function") {
        try {
          overlay.setPointerCapture(event.pointerId);
        } catch {
          // 拿不到捕获也能拖，只是指针移出覆盖层后收不到事件。
        }
      }
    },
    [enabled, toPage],
  );

  const onPointerMove = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      const start = startRef.current;
      if (!start) return false;
      const local = localPoint(event);
      const page = toPage(local);
      if (!draggingRef.current) {
        const moved = Math.hypot(page.x - start.x, page.y - start.y);
        if (moved <= AREA_DRAG_THRESHOLD_PX) return false;
        draggingRef.current = true;
      }
      setPointer(local);
      return true;
    },
    [toPage],
  );

  const onPointerUp = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      const start = startRef.current;
      const dragging = draggingRef.current;
      reset();
      if (!start || !dragging) return;
      const region = boxBetween(start, toPage(localPoint(event)));
      if (region.width < AREA_MIN_SIZE_PX || region.height < AREA_MIN_SIZE_PX) return;
      suppressClickRef.current = true;
      onArea(region);
    },
    [onArea, reset, toPage],
  );

  const cancel = useCallback(() => {
    const dragging = draggingRef.current;
    if (dragging) suppressClickRef.current = true;
    if (startRef.current) reset();
    return dragging;
  }, [reset]);

  const consumeClick = useCallback(() => {
    const suppressed = suppressClickRef.current;
    suppressClickRef.current = false;
    return suppressed;
  }, []);

  // 起点是页面坐标：按当前滚动换回视口坐标再画，拖拽中滚动时框跟着变。
  const start = startRef.current;
  let draft: BoxRect | null = null;
  if (start && pointer) {
    const scroll = frameScroll(iframeRef.current);
    draft = boxBetween({ x: start.x - scroll.x, y: start.y - scroll.y }, pointer);
  }

  return {
    draft,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel: reset,
    consumeClick,
    cancel,
  };
}
