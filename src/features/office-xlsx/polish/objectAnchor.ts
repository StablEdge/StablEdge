/**
 * 浮动对象（图片、形状、组合）的锚点几何：锚点 ↔ 100% 缩放下的像素矩形、拖动移动、八个手柄缩放、插入图片的初始锚点。
 * 锚点字段和设计附录 A.5 的 XlsxObjectAnchor 一致，单位是 EMU 原值（1 px = 9525 EMU），行列 0 基。
 * 回写时保留原锚点类型和 editAs，只改位置和尺寸，worker 照原样写回 xdr:*Anchor。
 * 批 1 的骨架合入后，锚点类型改为从批 1 的类型文件 re-export；行列尺寸由批 1 的布局对象按 XlsxAxisLike 提供。
 */

export const XLSX_EMU_PER_PX = 9525;
/** 对象缩放后的最小边长（CSS 像素，100% 缩放下）。 */
export const XLSX_OBJECT_MIN_PX = 4;

export type XlsxAnchorPointLike = {
  col: number;
  colOffEmu: number;
  row: number;
  rowOffEmu: number;
};
export type XlsxAnchorTypeLike = "twoCell" | "oneCell" | "absolute";
export type XlsxObjectAnchorLike = {
  type: XlsxAnchorTypeLike;
  editAs: XlsxAnchorTypeLike | null;
  from: XlsxAnchorPointLike | null;
  to: XlsxAnchorPointLike | null;
  ext: { cx: number; cy: number } | null;
  pos: { x: number; y: number } | null;
};

/** 一条轴（行或列）的布局：第 index 个的起点、尺寸（100% 缩放下的 CSS 像素，隐藏行列尺寸为 0），以及像素落在第几个。 */
export type XlsxAxisLike = {
  start(index: number): number;
  size(index: number): number;
  indexAt(px: number): number;
};

export type XlsxPxRect = { x: number; y: number; w: number; h: number };
export type XlsxResizeHandle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

export const emuToPx = (emu: number): number => emu / XLSX_EMU_PER_PX;
export const pxToEmu = (px: number): number => Math.round(px * XLSX_EMU_PER_PX);

function pointToPx(
  point: XlsxAnchorPointLike,
  cols: XlsxAxisLike,
  rows: XlsxAxisLike,
): { x: number; y: number } {
  return {
    x: cols.start(point.col) + Math.min(emuToPx(point.colOffEmu), cols.size(point.col)),
    y: rows.start(point.row) + Math.min(emuToPx(point.rowOffEmu), rows.size(point.row)),
  };
}

function pxToPoint(
  x: number,
  y: number,
  cols: XlsxAxisLike,
  rows: XlsxAxisLike,
): XlsxAnchorPointLike {
  const col = Math.max(0, cols.indexAt(Math.max(0, x)));
  const row = Math.max(0, rows.indexAt(Math.max(0, y)));
  const colOff = Math.min(Math.max(0, x - cols.start(col)), cols.size(col));
  const rowOff = Math.min(Math.max(0, y - rows.start(row)), rows.size(row));
  return { col, colOffEmu: pxToEmu(colOff), row, rowOffEmu: pxToEmu(rowOff) };
}

/** 锚点 → 像素矩形。锚点缺字段（文件不规范）时尽量用能拿到的部分，拿不到的按 0 处理。 */
export function anchorToRect(
  anchor: XlsxObjectAnchorLike,
  cols: XlsxAxisLike,
  rows: XlsxAxisLike,
): XlsxPxRect {
  const origin =
    anchor.type === "absolute" || !anchor.from
      ? { x: emuToPx(anchor.pos?.x ?? 0), y: emuToPx(anchor.pos?.y ?? 0) }
      : pointToPx(anchor.from, cols, rows);
  if (anchor.type === "twoCell" && anchor.to) {
    const end = pointToPx(anchor.to, cols, rows);
    return {
      x: origin.x,
      y: origin.y,
      w: Math.max(0, end.x - origin.x),
      h: Math.max(0, end.y - origin.y),
    };
  }
  return { ...origin, w: emuToPx(anchor.ext?.cx ?? 0), h: emuToPx(anchor.ext?.cy ?? 0) };
}

/** 像素矩形 → 锚点：保留原类型和 editAs，按类型填 from/to/ext/pos，不用的字段为 null。 */
export function rectToAnchor(
  rect: XlsxPxRect,
  original: Pick<XlsxObjectAnchorLike, "type" | "editAs">,
  cols: XlsxAxisLike,
  rows: XlsxAxisLike,
): XlsxObjectAnchorLike {
  const ext = { cx: pxToEmu(rect.w), cy: pxToEmu(rect.h) };
  const base = { type: original.type, editAs: original.editAs };
  if (original.type === "absolute") {
    return { ...base, from: null, to: null, ext, pos: { x: pxToEmu(rect.x), y: pxToEmu(rect.y) } };
  }
  const from = pxToPoint(rect.x, rect.y, cols, rows);
  if (original.type === "oneCell") return { ...base, from, to: null, ext, pos: null };
  return {
    ...base,
    from,
    to: pxToPoint(rect.x + rect.w, rect.y + rect.h, cols, rows),
    ext: null,
    pos: null,
  };
}

/** 拖动 / 方向键移动；不移出表格左上角。 */
export function moveRect(rect: XlsxPxRect, dx: number, dy: number): XlsxPxRect {
  return { ...rect, x: Math.max(0, rect.x + dx), y: Math.max(0, rect.y + dy) };
}

const HANDLE_SIDES: Record<XlsxResizeHandle, { h: -1 | 0 | 1; v: -1 | 0 | 1 }> = {
  n: { h: 0, v: -1 },
  s: { h: 0, v: 1 },
  e: { h: 1, v: 0 },
  w: { h: -1, v: 0 },
  ne: { h: 1, v: -1 },
  nw: { h: -1, v: -1 },
  se: { h: 1, v: 1 },
  sw: { h: -1, v: 1 },
};

/**
 * 拖手柄缩放。keepAspect = 角手柄保持宽高比（图片默认锁定，Shift 切换，由调用方决定）；边手柄不受影响。
 * 对边固定不动；最小边长 XLSX_OBJECT_MIN_PX；不越过表格左上角。
 */
export function resizeRect(
  rect: XlsxPxRect,
  handle: XlsxResizeHandle,
  dx: number,
  dy: number,
  keepAspect: boolean,
): XlsxPxRect {
  const side = HANDLE_SIDES[handle];
  const right = rect.x + rect.w;
  const bottom = rect.y + rect.h;
  let w = side.h === 0 ? rect.w : rect.w + side.h * dx;
  let h = side.v === 0 ? rect.h : rect.h + side.v * dy;
  if (keepAspect && side.h !== 0 && side.v !== 0 && rect.w > 0 && rect.h > 0) {
    const scale = Math.max(w / rect.w, h / rect.h);
    w = rect.w * scale;
    h = rect.h * scale;
  }
  w = Math.max(XLSX_OBJECT_MIN_PX, side.h < 0 ? Math.min(w, right) : w);
  h = Math.max(XLSX_OBJECT_MIN_PX, side.v < 0 ? Math.min(h, bottom) : h);
  return { x: side.h < 0 ? right - w : rect.x, y: side.v < 0 ? bottom - h : rect.y, w, h };
}

/**
 * 插入图片的初始锚点：左上角贴在活动格左上角，按原始像素尺寸，超过 maxPx（通常是当前可视区）时等比缩小。
 * 照 Excel 默认写成 twoCell + editAs=oneCell（随格移动、不随格缩放）。
 */
export function insertImageAnchor(
  cell: { row: number; col: number },
  natural: { w: number; h: number },
  maxPx: { w: number; h: number },
  cols: XlsxAxisLike,
  rows: XlsxAxisLike,
): XlsxObjectAnchorLike {
  const fit = Math.min(1, maxPx.w / Math.max(1, natural.w), maxPx.h / Math.max(1, natural.h));
  const w = Math.max(XLSX_OBJECT_MIN_PX, natural.w * fit);
  const h = Math.max(XLSX_OBJECT_MIN_PX, natural.h * fit);
  const rect = { x: cols.start(cell.col), y: rows.start(cell.row), w, h };
  return rectToAnchor(rect, { type: "twoCell", editAs: "oneCell" }, cols, rows);
}
