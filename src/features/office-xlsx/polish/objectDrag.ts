/**
 * 对象选择框的拖动 / 缩放 / 方向键换算（纯函数）。
 * 换算都在逻辑像素（zoom = 1）里做，屏幕上的预览框由逻辑结果按 zoom 推回去，所以夹边和最小尺寸只算一次。
 */
import type { XlsxObjectAnchor, XlsxSheetObject } from "../../../generated/commands";
import { XLSX_OBJECT_DRAG_THRESHOLD_PX, XLSX_OBJECT_NUDGE_PX } from "./constants";
import type { XlsxGridAxes } from "./gridBridge";
import {
  anchorToRect,
  moveRect,
  rectToAnchor,
  resizeRect,
  type XlsxPxRect,
  type XlsxResizeHandle,
} from "./objectAnchor";

export type XlsxObjectGesture = "move" | XlsxResizeHandle;

export type XlsxObjectDragStart = {
  gesture: XlsxObjectGesture;
  /** 按下时选择框的屏幕矩形（网格容器坐标）。 */
  screen: XlsxPxRect;
  /** 按下时对象的逻辑矩形。 */
  logical: XlsxPxRect;
  zoom: number;
  /** 角手柄默认是否锁宽高比（图片锁），按住 Shift 反过来。 */
  lockAspect: boolean;
};

export type XlsxObjectDragFrame = { logical: XlsxPxRect; screen: XlsxPxRect };

export const RESIZE_HANDLES: readonly XlsxResizeHandle[] = [
  "nw",
  "n",
  "ne",
  "e",
  "se",
  "s",
  "sw",
  "w",
];

/** 图片默认锁比例，其余（形状、图表、组合）不锁。 */
export function locksAspect(object: XlsxSheetObject): boolean {
  return object.kind === "picture";
}

export function objectLogicalRect(object: XlsxSheetObject, axes: XlsxGridAxes): XlsxPxRect {
  return anchorToRect(object.anchor, axes.cols, axes.rows);
}

export function dragFrame(
  start: XlsxObjectDragStart,
  dxScreen: number,
  dyScreen: number,
  shiftKey: boolean,
): XlsxObjectDragFrame {
  const dx = dxScreen / start.zoom;
  const dy = dyScreen / start.zoom;
  const logical =
    start.gesture === "move"
      ? moveRect(start.logical, dx, dy)
      : resizeRect(start.logical, start.gesture, dx, dy, start.lockAspect !== shiftKey);
  const screen = {
    x: start.screen.x + (logical.x - start.logical.x) * start.zoom,
    y: start.screen.y + (logical.y - start.logical.y) * start.zoom,
    w: logical.w * start.zoom,
    h: logical.h * start.zoom,
  };
  return { logical, screen };
}

/** 没超过点击阈值就当点击，不发 op。 */
export function pastThreshold(dxScreen: number, dyScreen: number): boolean {
  return Math.max(Math.abs(dxScreen), Math.abs(dyScreen)) >= XLSX_OBJECT_DRAG_THRESHOLD_PX;
}

const NUDGE: Record<string, { dx: number; dy: number }> = {
  ArrowLeft: { dx: -XLSX_OBJECT_NUDGE_PX, dy: 0 },
  ArrowRight: { dx: XLSX_OBJECT_NUDGE_PX, dy: 0 },
  ArrowUp: { dx: 0, dy: -XLSX_OBJECT_NUDGE_PX },
  ArrowDown: { dx: 0, dy: XLSX_OBJECT_NUDGE_PX },
};

/** 方向键移动后的逻辑矩形；不是方向键或已经贴边动不了时返回 null。 */
export function nudgeRect(logical: XlsxPxRect, key: string): XlsxPxRect | null {
  const step = NUDGE[key];
  if (!step) return null;
  const next = moveRect(logical, step.dx, step.dy);
  return next.x === logical.x && next.y === logical.y ? null : next;
}

/** 新的逻辑矩形 → 锚点：保留原锚点类型和 editAs。 */
export function anchorFor(
  object: XlsxSheetObject,
  logical: XlsxPxRect,
  axes: XlsxGridAxes,
): XlsxObjectAnchor {
  return rectToAnchor(logical, object.anchor, axes.cols, axes.rows);
}
