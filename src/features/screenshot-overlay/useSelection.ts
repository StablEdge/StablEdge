/**
 * 选区与选区手势：拉框新建、框内整体移动、8 个手柄缩放。选区存本屏物理像素整数。
 *
 * 手势起点存在 ref 里，指针移动时只按「起点 + 当前点」算新选区，不累积误差。
 */
import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { CLICK_SLOP_CSS_PX } from "./constants";
import {
  moveRect,
  normalizeRect,
  resizeRect,
  type HandleId,
  type Point,
  type Rect,
  type Size,
} from "./geometry";

export type SelectionGesture = "none" | "create" | "move" | "resize";

/** 拖动期间捕获指针；测试环境等没有指针捕获时照常处理，只是拖出窗口后收不到移动。 */
export function capturePointer(event: ReactPointerEvent<HTMLElement>): void {
  try {
    event.currentTarget.setPointerCapture(event.pointerId);
  } catch {
    // 不支持指针捕获。
  }
}

type Drag =
  | { kind: "create"; start: Point; moved: boolean }
  | { kind: "move"; start: Point; rect: Rect }
  | { kind: "resize"; handle: HandleId; rect: Rect };

export interface SelectionApi {
  selection: Rect | null;
  gesture: SelectionGesture;
  startCreate: (point: Point) => void;
  startMove: (point: Point, rect: Rect) => void;
  startResize: (handle: HandleId, rect: Rect) => void;
  /** 指针移动；没有手势时什么都不做。 */
  update: (point: Point) => void;
  /** 松手：拉框没拖出 CLICK_SLOP_CSS_PX 就当点了一下，不留选区。 */
  end: () => void;
  clear: () => void;
}

/**
 * @param bounds 本屏物理像素尺寸。
 * @param pointerScale CSS → 物理像素的倍数（devicePixelRatio），用于把「点一下」的阈值换成物理像素。
 */
export function useSelection(bounds: Size, pointerScale: number): SelectionApi {
  const [selection, setSelection] = useState<Rect | null>(null);
  const [gesture, setGesture] = useState<SelectionGesture>("none");
  const drag = useRef<Drag | null>(null);
  const slop = CLICK_SLOP_CSS_PX * pointerScale;

  const startCreate = useCallback((point: Point) => {
    drag.current = { kind: "create", start: point, moved: false };
    setSelection(null);
    setGesture("create");
  }, []);

  const startMove = useCallback((point: Point, rect: Rect) => {
    drag.current = { kind: "move", start: point, rect };
    setGesture("move");
  }, []);

  const startResize = useCallback((handle: HandleId, rect: Rect) => {
    drag.current = { kind: "resize", handle, rect };
    setGesture("resize");
  }, []);

  const update = useCallback(
    (point: Point) => {
      const current = drag.current;
      if (!current) return;
      switch (current.kind) {
        case "create": {
          const dx = Math.abs(point.x - current.start.x);
          const dy = Math.abs(point.y - current.start.y);
          if (!current.moved && dx < slop && dy < slop) return;
          current.moved = true;
          setSelection(normalizeRect(current.start, point));
          return;
        }
        case "move":
          setSelection(
            moveRect(current.rect, point.x - current.start.x, point.y - current.start.y, bounds),
          );
          return;
        case "resize":
          setSelection(resizeRect(current.rect, current.handle, point, bounds));
          return;
      }
    },
    [bounds, slop],
  );

  const end = useCallback(() => {
    const current = drag.current;
    drag.current = null;
    setGesture("none");
    if (!current) return;
    // 没拖开的拉框、缩成一条线的选区都不留。
    setSelection((rect) => {
      if (current.kind === "create" && !current.moved) return null;
      if (rect && (rect.width === 0 || rect.height === 0)) return null;
      return rect;
    });
  }, []);

  const clear = useCallback(() => {
    drag.current = null;
    setGesture("none");
    setSelection(null);
  }, []);

  return { selection, gesture, startCreate, startMove, startResize, update, end, clear };
}
