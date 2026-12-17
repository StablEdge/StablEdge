/**
 * 对象层每帧的摆位（界面无关，XlsxCanvasObjectLayer 用）。
 * - layerSnapshot：算出这一帧要挂哪些对象、各挂在哪个窗格，以及选中的那一份；
 * - signature 只含「换了就得重渲染」的东西：挂载的 对象 id + 窗格、窗格框、zoom、选中 id 及其框。
 *   纯滚动只改各份的 left / top，由对象层直接写 DOM，不 setState，图表 SVG 不重渲染；
 * - wheelDeltaPx：WheelEvent 的 delta 按 deltaMode（像素 / 行 / 页）换成 CSS 像素。
 */
import type { XlsxSheetObject } from "../../../generated/commands";
import {
  placeObjects,
  type XlsxObjectPanePart,
  type XlsxPlacedObject,
} from "../canvas/objectGeometry";
import type { XlsxViewport } from "../canvas/viewport";
import {
  XLSX_WHEEL_DELTA_MODE_LINE,
  XLSX_WHEEL_DELTA_MODE_PAGE,
  XLSX_WHEEL_LINE_PX,
  XLSX_WHEEL_PAGE_PX,
} from "../polish/constants";
import type { XlsxRect } from "./gridTypes";

export type XlsxObjectLayerSnapshot = {
  zoom: number;
  placed: XlsxPlacedObject[];
  selected: { object: XlsxSheetObject; part: XlsxObjectPanePart } | null;
  signature: string;
};

/** 选择框用哪一份：对象左上角所在的窗格；左上角被遮住时取露出面积最大的一份。 */
export function primaryPart(parts: readonly XlsxObjectPanePart[]): XlsxObjectPanePart | null {
  const inside = (p: XlsxObjectPanePart) =>
    p.box.x >= p.clip.x &&
    p.box.x < p.clip.x + p.clip.w &&
    p.box.y >= p.clip.y &&
    p.box.y < p.clip.y + p.clip.h;
  const area = (p: XlsxObjectPanePart) => {
    const w = Math.min(p.box.x + p.box.w, p.clip.x + p.clip.w) - Math.max(p.box.x, p.clip.x);
    const h = Math.min(p.box.y + p.box.h, p.clip.y + p.clip.h) - Math.max(p.box.y, p.clip.y);
    return Math.max(w, 0) * Math.max(h, 0);
  };
  return parts.find(inside) ?? [...parts].sort((a, b) => area(b) - area(a))[0] ?? null;
}

/** 一份对象在 DOM 里的键（同一对象跨冻结线时每个窗格一份）。 */
export function partKey(objectId: string, part: XlsxObjectPanePart): string {
  return `${objectId}:${part.pane}`;
}

/** 一份对象相对所在窗格裁剪框的偏移（对象层每帧直接写到 DOM 上）。 */
export function partOffset(part: XlsxObjectPanePart): { left: number; top: number } {
  return { left: part.box.x - part.clip.x, top: part.box.y - part.clip.y };
}

const rectSig = (r: XlsxRect) => `${r.x},${r.y},${r.w},${r.h}`;

export function layerSnapshot(
  view: XlsxViewport,
  objects: readonly XlsxSheetObject[],
  selectedId: string | null,
): XlsxObjectLayerSnapshot {
  const placed = placeObjects(view, objects);
  const hit = selectedId ? placed.find((p) => p.object.id === selectedId) : undefined;
  const part = hit ? primaryPart(hit.parts) : null;
  const selected = hit && part ? { object: hit.object, part } : null;
  const mounted = placed.map((p) => p.parts.map((x) => partKey(p.object.id, x)).join("|"));
  const signature = [
    view.zoom,
    view.panes.map((pane) => `${pane.pane}@${rectSig(pane.rect)}`).join(";"),
    mounted.join(";"),
    selected ? `${selected.object.id}@${rectSig(selected.part.box)}` : "-",
  ].join("#");
  return { zoom: view.zoom, placed, selected, signature };
}

/** 滚轮 delta → CSS 像素（行、页按批 4 缩放用的同一套折算）。 */
export function wheelDeltaPx(delta: number, deltaMode: number): number {
  if (deltaMode === XLSX_WHEEL_DELTA_MODE_LINE) return delta * XLSX_WHEEL_LINE_PX;
  if (deltaMode === XLSX_WHEEL_DELTA_MODE_PAGE) return delta * XLSX_WHEEL_PAGE_PX;
  return delta;
}
