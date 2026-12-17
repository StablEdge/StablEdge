/**
 * 框选的几何与命中（纯函数，无 React）。
 *
 * 坐标都是幻灯片画布内的 CSS 像素，与渲染项的布局盒同一坐标系。命中按布局盒算，
 * 不考虑旋转后的实际外形：旋转过的形状按它旋转前的外接矩形判定。只有「文字是否被盖住」
 * （`isTextCoveredAt`）按旋转后的实际矩形算，免得看着没被盖住的字点不进去。
 */
import { rotationDegOf } from "../render/pptxPaintLayers";
import type { PptxRenderItem, ShapeBox } from "../render/pptxShapeTreeRenderer";
import type { PptxObjectRef } from "./pptxSelection";

export interface CanvasPoint {
  x: number;
  y: number;
}

/** 指针移动超过这个距离（CSS 像素）才算开始拖框，否则按单击处理。 */
export const MARQUEE_DRAG_THRESHOLD_PX = 4;
/** 判定「完整落在框里」时容忍的亚像素误差（CSS 像素）。 */
export const MARQUEE_CONTAIN_EPSILON_PX = 0.5;
/** 单击命中时向外放宽的距离（CSS 像素），让高度为 0 的线条也点得中。 */
export const OBJECT_HIT_SLOP_PX = 3;
/**
 * 画布里自带交互的浮层控件（例如批注标记）在自己的节点上加这个属性：
 * 按在它上面不算点对象、也不起拖框，鼠标事件原样交给控件自己处理。
 */
export const PPTX_CANVAS_CONTROL_ATTR = "data-pptx-canvas-control";

/** 两点围成的框（宽高非负）。 */
export function boxBetween(a: CanvasPoint, b: CanvasPoint): ShapeBox {
  return {
    leftPx: Math.min(a.x, b.x),
    topPx: Math.min(a.y, b.y),
    widthPx: Math.abs(a.x - b.x),
    heightPx: Math.abs(a.y - b.y),
  };
}

/** `inner` 是否完整落在 `outer` 里。 */
export function boxContains(outer: ShapeBox, inner: ShapeBox): boolean {
  const e = MARQUEE_CONTAIN_EPSILON_PX;
  return (
    inner.leftPx >= outer.leftPx - e &&
    inner.topPx >= outer.topPx - e &&
    inner.leftPx + inner.widthPx <= outer.leftPx + outer.widthPx + e &&
    inner.topPx + inner.heightPx <= outer.topPx + outer.heightPx + e
  );
}

function boxHasPoint(box: ShapeBox, point: CanvasPoint): boolean {
  const s = OBJECT_HIT_SLOP_PX;
  return (
    point.x >= box.leftPx - s &&
    point.x <= box.leftPx + box.widthPx + s &&
    point.y >= box.topPx - s &&
    point.y <= box.topPx + box.heightPx + s
  );
}

/** 渲染项 → 可选中对象。 */
export function objectRefOf(item: PptxRenderItem): PptxObjectRef {
  switch (item.kind) {
    case "image":
      return { key: item.key, type: item.kind, shapeId: item.image.imageId };
    case "table":
      return { key: item.key, type: item.kind, shapeId: item.table.shapeId };
    case "chart":
      return { key: item.key, type: item.kind, shapeId: item.chart.shapeId };
    default:
      return { key: item.key, type: item.kind, shapeId: item.shape.shapeId };
  }
}

/** 本页全部可选中对象，顺序同渲染项（由底到顶）。 */
export function objectRefs(items: PptxRenderItem[]): PptxObjectRef[] {
  return items.map(objectRefOf);
}

/** 完整落在框里的对象。只碰到一部分的不算。 */
export function objectsInside(items: PptxRenderItem[], region: ShapeBox): PptxObjectRef[] {
  return items.filter((item) => boxContains(region, item.box)).map(objectRefOf);
}

/** 该点上最靠上层的对象；点在空白处返回 null。 */
export function topObjectAt(items: PptxRenderItem[], point: CanvasPoint): PptxObjectRef | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (boxHasPoint(items[i].box, point)) return objectRefOf(items[i]);
  }
  return null;
}

/** 点是否落在这一项实际占的矩形里（考虑旋转，不放宽）。 */
function itemHasPoint(item: PptxRenderItem, point: CanvasPoint): boolean {
  const { box } = item;
  const dx = point.x - (box.leftPx + box.widthPx / 2);
  const dy = point.y - (box.topPx + box.heightPx / 2);
  const rad = (-rotationDegOf(item) * Math.PI) / 180;
  const localX = dx * Math.cos(rad) - dy * Math.sin(rad);
  const localY = dx * Math.sin(rad) + dy * Math.cos(rad);
  return Math.abs(localX) <= box.widthPx / 2 && Math.abs(localY) <= box.heightPx / 2;
}

/** 这一项会不会把它下面的东西挡住：图片，或带填充的图形。只有边线的图形中间是空的，不算。 */
function blocksWhatIsBelow(item: PptxRenderItem): boolean {
  if (item.kind === "image") return true;
  if (item.kind !== "graphic") return false;
  const { fillColor, fillHex, gradient } = item.shape;
  return gradient !== null || (fillColor ? fillColor.alpha > 0 : fillHex !== null);
}

/**
 * 该点上的文字是否被排在它上面的图片或带填充的图形盖住了。盖住的字看不见，也就不该点进去
 * 打字：这次点击按「点在对象上」处理，选中的是上面那个对象。
 *
 * 从最上面往下找第一个占着这一点的项：是图片或带填充的图形就算盖住；是文本框、表格、图表
 * 则没盖住（指针下的字就是它的）；只有边线的图形跳过，继续往下找。
 */
export function isTextCoveredAt(items: PptxRenderItem[], point: CanvasPoint): boolean {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (!itemHasPoint(item, point)) continue;
    if (blocksWhatIsBelow(item)) return true;
    if (item.kind !== "graphic") return false;
  }
  return false;
}

/** 在 `base` 后面接上 `extra` 里还没有的对象（按住 Shift / Ctrl 拖框时的并集）。 */
export function mergeObjects(base: PptxObjectRef[], extra: PptxObjectRef[]): PptxObjectRef[] {
  const seen = new Set(base.map((object) => object.key));
  return [...base, ...extra.filter((object) => !seen.has(object.key))];
}
