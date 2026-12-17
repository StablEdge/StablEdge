import type { DocxAnchor, DocxAnchorPosition } from "../../../generated/commands";
import type { DocxPageItem } from "./docxPaginationUnits";

/** 96 dpi 下 1px = 9525 EMU（914400 EMU / 英寸）。 */
export const EMU_PER_PX = 9525;

export function emuToPx(emu: number | null | undefined): number {
  return (emu ?? 0) / EMU_PER_PX;
}

/** 页面几何（未缩放 px）：锚定对象按 relativeFrom 在这些框里定位。 */
export interface DocxPageGeometry {
  pageWidth: number;
  pageHeight: number;
  paddingTop: number;
  paddingRight: number;
  paddingBottom: number;
  paddingLeft: number;
}

interface Span {
  start: number;
  end: number;
}

function horizontalFrame(relativeFrom: string, g: DocxPageGeometry): Span {
  switch (relativeFrom) {
    case "page":
      return { start: 0, end: g.pageWidth };
    case "leftMargin":
    case "insideMargin":
      return { start: 0, end: g.paddingLeft };
    case "rightMargin":
    case "outsideMargin":
      return { start: g.pageWidth - g.paddingRight, end: g.pageWidth };
    // margin / column / character：版心（单栏；character 近似为栏左边）。
    default:
      return { start: g.paddingLeft, end: g.pageWidth - g.paddingRight };
  }
}

function verticalFrame(relativeFrom: string, g: DocxPageGeometry, paragraphTop: number): Span {
  switch (relativeFrom) {
    case "page":
      return { start: 0, end: g.pageHeight };
    case "margin":
      return { start: g.paddingTop, end: g.pageHeight - g.paddingBottom };
    case "topMargin":
      return { start: 0, end: g.paddingTop };
    case "bottomMargin":
      return { start: g.pageHeight - g.paddingBottom, end: g.pageHeight };
    // paragraph / line：段落盒顶（line 近似为段首行）。
    default:
      return { start: paragraphTop, end: g.pageHeight - g.paddingBottom };
  }
}

/** 对齐方式 → 对象在参照框里的位置比例（0 靠起点、0.5 居中、1 靠终点）。inside / outside 按页的奇偶：
 *  WPS 实测（不开对称页边距也一样）奇数页 outside 靠右、偶数页靠左，inside 相反。 */
function alignFraction(align: string | null | undefined, oddPage: boolean): number {
  switch (align) {
    case "center":
      return 0.5;
    case "right":
    case "bottom":
      return 1;
    case "outside":
      return oddPage ? 1 : 0;
    case "inside":
      return oddPage ? 0 : 1;
    default:
      return 0;
  }
}

/** 一个方向上的定位：at 是参照点，shift 是对象自身尺寸要往回退的比例（尺寸未知时交给 CSS translate）。 */
function place(
  position: DocxAnchorPosition | null | undefined,
  frame: Span,
  size: number | null,
  oddPage: boolean,
): { at: number; shift: number } {
  if (!position) return { at: frame.start, shift: 0 };
  if (position.offsetEmu !== null && position.offsetEmu !== undefined) {
    return { at: frame.start + emuToPx(position.offsetEmu), shift: 0 };
  }
  const fraction = alignFraction(position.align, oddPage);
  const at = frame.start + (frame.end - frame.start) * fraction;
  return size === null ? { at, shift: fraction } : { at: at - size * fraction, shift: 0 };
}

/** 根据文字调整大小、不换行的文本框（WPS 默认页码的写法）：框缩到文字宽高，文件里存的宽高不算数。 */
export function anchorFitsText(anchor: DocxAnchor): boolean {
  return anchor.kind === "textBox" && Boolean(anchor.noWrap) && Boolean(anchor.autoFit);
}

export interface DocxAnchorPlacement {
  left: number;
  top: number;
  /** 对象要按自身宽 / 高往左 / 上退的比例；只在尺寸随文字且不为 0 时给出。 */
  shiftX?: number;
  shiftY?: number;
}

/**
 * 锚定对象在页面盒里的左上角（未缩放 px）。paragraphTop 是锚定段落盒顶在页面盒里的 y；
 * oddPage 给 inside / outside 对齐用（缺省按奇数页）。
 */
export function anchorPagePosition(
  anchor: DocxAnchor,
  geometry: DocxPageGeometry,
  paragraphTop: number,
  oddPage = true,
): DocxAnchorPlacement {
  const fits = anchorFitsText(anchor);
  const h = anchor.horizontal;
  const v = anchor.vertical;
  const x = place(
    h,
    horizontalFrame(h?.relativeFrom ?? "column", geometry),
    fits ? null : emuToPx(anchor.widthEmu),
    oddPage,
  );
  const y = place(
    v,
    verticalFrame(v?.relativeFrom ?? "paragraph", geometry, paragraphTop),
    fits ? null : emuToPx(anchor.heightEmu),
    oddPage,
  );
  return {
    left: x.at,
    top: y.at,
    ...(x.shift ? { shiftX: x.shift } : {}),
    ...(y.shift ? { shiftY: y.shift } : {}),
  };
}

/** 单元格里的锚定对象：相对所在段落盒定位（Word layoutInCell 缺省开），只取偏移。 */
export function anchorCellPosition(anchor: DocxAnchor): { left: number; top: number } {
  return {
    left: emuToPx(anchor.horizontal?.offsetEmu ?? 0),
    top: emuToPx(anchor.vertical?.offsetEmu ?? 0),
  };
}

export interface DocxPageAnchorRef {
  paragraphId: string;
  anchor: DocxAnchor;
}

const FLOAT_WRAPS = new Set(["square", "tight", "through"]);
const PARAGRAPH_FRAMES = new Set(["paragraph", "line"]);

/**
 * 锚定对象对正文流的影响（环绕方式）：
 * - space：上下型（topAndBottom）且纵向相对段落 / 行——段首占位到对象底边，文字从对象下方开始；
 * - float：四周型 / 紧密型 / 穿越型图片——用 CSS float 近似（文字绕到一侧），对象画在段落里；
 * - none：其余（浮于文字上方 / 衬于文字下方、相对页面的上下型、文本框的四周型）不占正文高度。
 */
export function anchorFlowOf(anchor: DocxAnchor): "space" | "float" | "none" {
  if (
    anchor.wrap === "topAndBottom" &&
    PARAGRAPH_FRAMES.has(anchor.vertical?.relativeFrom ?? "paragraph")
  ) {
    return "space";
  }
  if (anchor.kind === "image" && FLOAT_WRAPS.has(anchor.wrap)) return "float";
  return "none";
}

/** 上下型对象在段首占的高度：纵向偏移 + 对象高 + 下方环绕距离（不小于 0）。 */
export function anchorSpaceHeightPx(anchor: DocxAnchor): number {
  const offset = emuToPx(anchor.vertical?.offsetEmu ?? 0);
  return Math.max(0, offset + emuToPx(anchor.heightEmu) + emuToPx(anchor.distEmu?.bottom));
}

const COLUMN_FRAMES = new Set(["column", "margin", "character"]);

/** 四周型图片的 float 近似：右对齐向右浮，其余向左浮并用栏内偏移做左边距。 */
export function anchorFloatBox(anchor: DocxAnchor) {
  const h = anchor.horizontal;
  const right = h?.align === "right" || h?.align === "outside";
  const offsetX =
    h && COLUMN_FRAMES.has(h.relativeFrom) && h.offsetEmu != null
      ? Math.max(0, emuToPx(h.offsetEmu))
      : 0;
  const v = anchor.vertical;
  const offsetY =
    v && PARAGRAPH_FRAMES.has(v.relativeFrom) ? Math.max(0, emuToPx(v.offsetEmu ?? 0)) : 0;
  const dist = anchor.distEmu;
  return {
    float: right ? ("right" as const) : ("left" as const),
    width: emuToPx(anchor.widthEmu),
    height: emuToPx(anchor.heightEmu),
    marginTop: offsetY,
    marginLeft: right ? emuToPx(dist?.left) : offsetX,
    marginRight: right ? 0 : emuToPx(dist?.right),
    marginBottom: emuToPx(dist?.bottom),
  };
}

/** 本页画在页面层的锚定对象（float 的画在段落里）：段落跨页拆分时只随首片出现（锚点在段首）。 */
export function pageAnchorsOf(items: DocxPageItem[]): DocxPageAnchorRef[] {
  const out: DocxPageAnchorRef[] = [];
  for (const item of items) {
    if (item.block.kind !== "paragraph") continue;
    if (item.clip && !item.clip.first) continue;
    for (const anchor of item.block.anchors ?? []) {
      if (anchorFlowOf(anchor) !== "float") out.push({ paragraphId: item.block.id, anchor });
    }
  }
  return out;
}
