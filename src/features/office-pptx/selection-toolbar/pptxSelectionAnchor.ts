/**
 * PPT 选区的定位（锚点）与矩形：工具栏浮在矩形下方，标注按锚点在画布上重新画出高亮。
 *
 * - 对象：页号 + 形状 id（和对话引用里的 shapeIds 同一套 id）。
 * - 文字：页号 + 所在文本框的形状 id + 段落（该段第一个 run 的 id，画布里对应 `data-run-id`，
 *   和查找用的段落定位一致）+ 段内偏移。每段是一个独立的可编辑节点，拖选不会跨段。
 *
 * 段内偏移按「正文文字」算：项目符号等不可编辑的装饰不计，和查找高亮同一套取字规则。
 */
import { PPTX_EDITABLE_TEXT_SELECTOR } from "../../../components/editor/office/pptx/contextmenu/pptxContextMenuConstants";
import type {
  PptxParagraph,
  PptxSlide,
} from "../../../components/editor/office/pptx/model/pptxModel";
import type { PptxRenderItem } from "../../../components/editor/office/pptx/render/pptxShapeTreeRenderer";
import {
  buildTextIndex,
  rangeFromIndex,
  skipDecorations,
  type OfficeFindTextIndex,
} from "../../office-find/officeFindDom";
import { PPTX_SELECTION_KIND } from "./constants";

const RUN_ID_ATTR = "data-run-id";

export interface PptxObjectsAnchor {
  kind: typeof PPTX_SELECTION_KIND.OBJECTS;
  slideIndex: number;
  /** 渲染顺序（由底到顶）。 */
  shapeIds: string[];
}

export interface PptxTextAnchor {
  kind: typeof PPTX_SELECTION_KIND.TEXT;
  slideIndex: number;
  shapeId: string;
  /** 段落第一个 run 的 id。 */
  paragraphKey: string;
  offset: number;
  length: number;
  /** 选中的原文：段落改过字以后靠它重新找位置。 */
  text: string;
}

export type PptxSelectionAnchor = PptxObjectsAnchor | PptxTextAnchor;

/** 视口坐标（和 `getBoundingClientRect` 同一坐标系）。 */
export interface PptxClientRect {
  top: number;
  left: number;
  right: number;
  bottom: number;
}

interface ParagraphOwner {
  shapeId: string;
  paragraphKey: string;
}

function ownerIn(
  paragraphs: readonly PptxParagraph[],
  shapeId: string,
  runId: string,
): ParagraphOwner | null {
  for (const paragraph of paragraphs) {
    const first = paragraph.runs[0];
    if (first && paragraph.runs.some((run) => run.id === runId)) {
      return { shapeId, paragraphKey: first.id };
    }
  }
  return null;
}

/** 某个 run 所在的文本框（或表格）和段落；本页没有这个 run 时为 null。 */
export function paragraphOwner(slide: PptxSlide, runId: string): ParagraphOwner | null {
  for (const shape of slide.shapes) {
    const found = ownerIn(shape.paragraphs, shape.shapeId, runId);
    if (found) return found;
  }
  for (const table of slide.tables) {
    const paragraphs = table.rows.flatMap((row) => row.flatMap((cell) => cell.paragraphs));
    const found = ownerIn(paragraphs, table.shapeId, runId);
    if (found) return found;
  }
  return null;
}

/** 选中对象的外接矩形（视口坐标）；`canvasRect` 是画布节点的 `getBoundingClientRect()`。 */
export function objectsRect(
  items: readonly PptxRenderItem[],
  canvasRect: Pick<DOMRect, "top" | "left">,
): PptxClientRect | null {
  if (items.length === 0) return null;
  const boxes = items.map((item) => item.box);
  return {
    top: canvasRect.top + Math.min(...boxes.map((box) => box.topPx)),
    left: canvasRect.left + Math.min(...boxes.map((box) => box.leftPx)),
    right: canvasRect.left + Math.max(...boxes.map((box) => box.leftPx + box.widthPx)),
    bottom: canvasRect.top + Math.max(...boxes.map((box) => box.topPx + box.heightPx)),
  };
}

/** DOM 位置（容器 + 偏移）在段落正文里的字符偏移。 */
export function boundaryOffset(index: OfficeFindTextIndex, node: Node, offset: number): number {
  const direct = index.chunks.find((chunk) => chunk.node === node);
  if (direct) return direct.start + Math.min(offset, direct.node.data.length);
  const point = document.createRange();
  point.setStart(node, offset);
  let count = 0;
  for (const chunk of index.chunks) {
    // 边界落在元素上时，文本节点要么整段在它前面，要么整段在后面。
    if (point.comparePoint(chunk.node, 0) < 0) count = chunk.start + chunk.node.data.length;
  }
  return count;
}

function editableOf(node: Node): HTMLElement | null {
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return element?.closest<HTMLElement>(PPTX_EDITABLE_TEXT_SELECTOR) ?? null;
}

/**
 * 画布里拖选的文字 → 锚点。选区为空、跨了段落、不在本页画布里，或只选到空白时为 null。
 */
export function textAnchorOf(
  range: Range,
  canvas: HTMLElement,
  slide: PptxSlide,
): PptxTextAnchor | null {
  if (range.collapsed) return null;
  const editable = editableOf(range.startContainer);
  if (!editable || editableOf(range.endContainer) !== editable || !canvas.contains(editable)) {
    return null;
  }
  const runId = editable.querySelector(`[${RUN_ID_ATTR}]`)?.getAttribute(RUN_ID_ATTR);
  const owner = runId ? paragraphOwner(slide, runId) : null;
  if (!owner) return null;
  const index = buildTextIndex(editable, skipDecorations);
  const start = boundaryOffset(index, range.startContainer, range.startOffset);
  const end = boundaryOffset(index, range.endContainer, range.endOffset);
  const text = index.text.slice(start, end);
  if (!text.trim()) return null;
  return {
    kind: PPTX_SELECTION_KIND.TEXT,
    slideIndex: slide.index,
    ...owner,
    offset: start,
    length: end - start,
    text,
  };
}

/**
 * 按锚点在画布里重新找出文字的 Range（画高亮用）。段落改过字、原位置对不上原文时，
 * 退而在段内找第一处原文；原文已经不在了就不画。
 */
export function rangeOfTextAnchor(canvas: HTMLElement, anchor: PptxTextAnchor): Range | null {
  // 按属性值逐个比对，不拼选择器：run id 来自文件，可能含选择器里的特殊字符。
  const run = Array.from(canvas.querySelectorAll(`[${RUN_ID_ATTR}]`)).find(
    (span) => span.getAttribute(RUN_ID_ATTR) === anchor.paragraphKey,
  );
  const editable = run ? editableOf(run) : null;
  if (!editable) return null;
  const index = buildTextIndex(editable, skipDecorations);
  const exact = index.text.slice(anchor.offset, anchor.offset + anchor.length) === anchor.text;
  const offset = exact ? anchor.offset : index.text.indexOf(anchor.text);
  return offset < 0 ? null : rangeFromIndex(index, offset, anchor.text.length);
}

/**
 * 只留矩形落在可见区域（编辑区滚动容器）里的部分：放大后选中的对象比视口还高时，
 * 浮条按整块摆会跑到屏幕外。完全看不见时为 null。
 */
export function clipRect(rect: PptxClientRect, bounds: PptxClientRect): PptxClientRect | null {
  const clipped = {
    top: Math.max(rect.top, bounds.top),
    left: Math.max(rect.left, bounds.left),
    right: Math.min(rect.right, bounds.right),
    bottom: Math.min(rect.bottom, bounds.bottom),
  };
  return clipped.top < clipped.bottom && clipped.left < clipped.right ? clipped : null;
}

/** Range 的矩形（视口坐标）。 */
export function rangeRect(range: Range): PptxClientRect {
  const { top, left, right, bottom } = range.getBoundingClientRect();
  return { top, left, right, bottom };
}
