/**
 * 浮动对象的位置（附录 A.5）：锚点 → 表格逻辑像素（zoom = 1）→ 各窗格里的容器矩形。
 *
 * - EMU 换像素按 96 DPI（9525 EMU = 1 px），和旧图表层一致。
 * - twoCell 用 from / to；oneCell 用 from + ext；absolute 用 pos + ext。缺字段的锚点返回 null（不画）。
 * - 格内偏移超过格子宽高时夹到格内（隐藏行列宽高为 0，夹完正好贴在下一格起点），照 Excel。
 * - 横跨冻结线的对象和 Excel 一样分到几个窗格里各画一份，每份按窗格裁剪。
 */
import type {
  XlsxAnchorPoint,
  XlsxObjectAnchor,
  XlsxSheetObject,
} from "../../../generated/commands";
import type { XlsxSheetGeometry } from "../data/sheetLayout";
import type { XlsxPane, XlsxRect } from "../ui/gridTypes";
import type { XlsxViewport } from "./viewport";

export const EMU_PER_PX = 9525;

type AnchorGeometry = Pick<XlsxSheetGeometry, "colLeft" | "colWidth" | "rowTop" | "rowHeight">;

function emuPx(emu: number): number {
  return emu / EMU_PER_PX;
}

function pointX(g: AnchorGeometry, p: XlsxAnchorPoint): number {
  return g.colLeft(p.col) + Math.min(Math.max(emuPx(p.colOffEmu), 0), g.colWidth(p.col));
}

function pointY(g: AnchorGeometry, p: XlsxAnchorPoint): number {
  return g.rowTop(p.row) + Math.min(Math.max(emuPx(p.rowOffEmu), 0), g.rowHeight(p.row));
}

/** 对象外框（表格逻辑像素）。锚点不完整返回 null。 */
export function anchorRect(g: AnchorGeometry, anchor: XlsxObjectAnchor): XlsxRect | null {
  if (anchor.type === "twoCell") {
    if (!anchor.from || !anchor.to) return null;
    const x = pointX(g, anchor.from);
    const y = pointY(g, anchor.from);
    return {
      x,
      y,
      w: Math.max(0, pointX(g, anchor.to) - x),
      h: Math.max(0, pointY(g, anchor.to) - y),
    };
  }
  if (!anchor.ext) return null;
  const size = { w: Math.max(0, emuPx(anchor.ext.cx)), h: Math.max(0, emuPx(anchor.ext.cy)) };
  if (anchor.type === "oneCell") {
    return anchor.from ? { x: pointX(g, anchor.from), y: pointY(g, anchor.from), ...size } : null;
  }
  return anchor.pos ? { x: emuPx(anchor.pos.x), y: emuPx(anchor.pos.y), ...size } : null;
}

export type XlsxObjectPanePart = {
  pane: XlsxPane;
  /** 窗格可见区（容器 CSS 像素），对象这一份裁剪到这里。 */
  clip: XlsxRect;
  /** 对象整框在容器里的位置（CSS 像素，未裁剪）。 */
  box: XlsxRect;
};

function intersects(a: XlsxRect, b: XlsxRect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/**
 * 逻辑矩形在各窗格里的位置。冻结窗格只显示冻结区里的那一截，滚动窗格只显示冻结线之后的那一截：
 * 换到容器坐标后按窗格矩形裁剪就正好是这个效果（冻结区以外的部分落在冻结窗格矩形外，反之亦然）。
 */
export function objectPaneParts(view: XlsxViewport, rect: XlsxRect): XlsxObjectPanePart[] {
  const parts: XlsxObjectPanePart[] = [];
  for (const pane of view.panes) {
    const box = {
      x: pane.rect.x + (rect.x - pane.originX) * view.zoom,
      y: pane.rect.y + (rect.y - pane.originY) * view.zoom,
      w: rect.w * view.zoom,
      h: rect.h * view.zoom,
    };
    if (box.w <= 0 || box.h <= 0 || !intersects(box, pane.rect)) continue;
    parts.push({ pane: pane.pane, clip: pane.rect, box });
  }
  return parts;
}

export type XlsxPlacedObject = { object: XlsxSheetObject; parts: XlsxObjectPanePart[] };

/** 要画的对象：去掉隐藏的和锚点不完整的，按 z 从下到上排好；完全不在视口里的也去掉。 */
export function placeObjects(
  view: XlsxViewport,
  objects: readonly XlsxSheetObject[],
): XlsxPlacedObject[] {
  const placed: XlsxPlacedObject[] = [];
  for (const object of [...objects].sort((a, b) => a.z - b.z)) {
    if (object.hidden) continue;
    const rect = anchorRect(view.geometry, object.anchor);
    if (!rect) continue;
    const parts = objectPaneParts(view, rect);
    if (parts.length > 0) placed.push({ object, parts });
  }
  return placed;
}
