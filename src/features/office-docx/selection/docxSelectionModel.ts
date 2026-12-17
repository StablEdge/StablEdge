/**
 * 跨段选区的纯模型运算：端点比较、排序、全选、逐字移动、按段切片。只看 model，不碰 DOM。
 * 段落 key 不透明，只比较相等；顺序按 model.blocks 下标（各节共用一套下标）。
 */
import type { DocxBlock } from "../../../generated/commands";
import type { DocxModel } from "../model/docxModel";
import type { DocxParagraphModel } from "../ui/review/docxReviewModel";
import { DOCX_SELECTION_DIRECTION, type DocxSelectionDirection } from "./docxSelectionConstants";
import type { DocxBlockKey, DocxPoint, DocxRange } from "./docxSelectionTypes";

type DocxTableModel = Extract<DocxBlock, { kind: "table" }>;

export interface DocxParagraphSlice {
  kind: "paragraph";
  block: DocxParagraphModel;
  /** model.blocks 里的下标。 */
  index: number;
  from: number;
  to: number;
}

export interface DocxTableSlice {
  kind: "table";
  block: DocxTableModel;
  index: number;
}

export type DocxRangeSlice = DocxParagraphSlice | DocxTableSlice;

/** 段落的最终版文字（与 readEditableText 同口径，偏移都按它算）。 */
export function paragraphText(block: DocxParagraphModel): string {
  return block.text;
}

export function blockIndexOf(model: DocxModel, key: DocxBlockKey): number {
  return model.blocks.findIndex((block) => block.id === key);
}

export function paragraphOf(
  model: DocxModel,
  key: DocxBlockKey,
): { block: DocxParagraphModel; index: number } | null {
  const index = blockIndexOf(model, key);
  const block = model.blocks[index];
  return block?.kind === "paragraph" ? { block, index } : null;
}

/** 端点还能用：段落还在，偏移没越界。 */
export function isValidPoint(model: DocxModel, point: DocxPoint): boolean {
  const found = paragraphOf(model, point.paragraphId);
  return (
    found !== null &&
    Number.isInteger(point.offset) &&
    point.offset >= 0 &&
    point.offset <= paragraphText(found.block).length
  );
}

export function comparePoints(model: DocxModel, a: DocxPoint, b: DocxPoint): number {
  if (a.paragraphId === b.paragraphId) return a.offset - b.offset;
  return blockIndexOf(model, a.paragraphId) - blockIndexOf(model, b.paragraphId);
}

export function samePoint(a: DocxPoint, b: DocxPoint): boolean {
  return a.paragraphId === b.paragraphId && a.offset === b.offset;
}

/** 锚点 + 焦点 → 按文档顺序排好的范围。 */
export function orderedRange(model: DocxModel, anchor: DocxPoint, focus: DocxPoint): DocxRange {
  return comparePoints(model, anchor, focus) <= 0
    ? { start: anchor, end: focus }
    : { start: focus, end: anchor };
}

export function isCollapsedRange(range: DocxRange): boolean {
  return samePoint(range.start, range.end);
}

export function spansParagraphs(range: DocxRange): boolean {
  return range.start.paragraphId !== range.end.paragraphId;
}

function paragraphAtOrAfter(
  model: DocxModel,
  from: number,
  step: DocxSelectionDirection,
): { block: DocxParagraphModel; index: number } | null {
  for (let index = from; index >= 0 && index < model.blocks.length; index += step) {
    const block = model.blocks[index]!;
    if (block.kind === "paragraph") return { block, index };
  }
  return null;
}

export function paragraphStart(block: DocxParagraphModel): DocxPoint {
  return { paragraphId: block.id, offset: 0 };
}

export function paragraphEnd(block: DocxParagraphModel): DocxPoint {
  return { paragraphId: block.id, offset: paragraphText(block).length };
}

export function documentStart(model: DocxModel): DocxPoint | null {
  const first = paragraphAtOrAfter(model, 0, DOCX_SELECTION_DIRECTION.FORWARD);
  return first ? paragraphStart(first.block) : null;
}

export function documentEnd(model: DocxModel): DocxPoint | null {
  const last = paragraphAtOrAfter(
    model,
    model.blocks.length - 1,
    DOCX_SELECTION_DIRECTION.BACKWARD,
  );
  return last ? paragraphEnd(last.block) : null;
}

/** Ctrl+A：正文第一段段首到最后一段段末（页眉页脚、批注不在内）。 */
export function selectAllRange(model: DocxModel): DocxRange | null {
  const start = documentStart(model);
  const end = documentEnd(model);
  return start && end ? { start, end } : null;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** 逐字移动一格：段首往前跳到上一段段末，段末往后跳到下一段段首（跳过表格）；到头不动。 */
export function stepPoint(
  model: DocxModel,
  point: DocxPoint,
  direction: DocxSelectionDirection,
): DocxPoint {
  const found = paragraphOf(model, point.paragraphId);
  if (!found) return point;
  const text = paragraphText(found.block);
  const next = point.offset + direction;
  if (next >= 0 && next <= text.length) {
    // 不把代理对拆开。
    const lands = isLowSurrogate(text.charCodeAt(next)) ? next + direction : next;
    return { paragraphId: point.paragraphId, offset: Math.max(0, Math.min(text.length, lands)) };
  }
  const neighbour = paragraphAtOrAfter(model, found.index + direction, direction);
  if (!neighbour) return point;
  return direction === DOCX_SELECTION_DIRECTION.FORWARD
    ? paragraphStart(neighbour.block)
    : paragraphEnd(neighbour.block);
}

/** 范围按块切开：首尾段只取选中部分，中间的段整段、表格整张。 */
export function rangeSlices(model: DocxModel, range: DocxRange): DocxRangeSlice[] {
  const first = blockIndexOf(model, range.start.paragraphId);
  const last = blockIndexOf(model, range.end.paragraphId);
  if (first < 0 || last < first) return [];
  const slices: DocxRangeSlice[] = [];
  for (let index = first; index <= last; index += 1) {
    const block = model.blocks[index]!;
    if (block.kind === "table") {
      slices.push({ kind: "table", block, index });
      continue;
    }
    const length = paragraphText(block).length;
    slices.push({
      kind: "paragraph",
      block,
      index,
      from: index === first ? Math.min(range.start.offset, length) : 0,
      to: index === last ? Math.min(range.end.offset, length) : length,
    });
  }
  return slices;
}
