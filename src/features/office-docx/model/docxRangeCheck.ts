import type { DocxBlock } from "../../../generated/commands";
import {
  DOCX_RANGE_EDIT_ERROR,
  type DocxBlockKey,
  type DocxRange,
  type DocxRangeEditError,
} from "../selection/docxSelectionTypes";
import { rowHasRevision, type DocxParagraphModel } from "../ui/review/docxReviewModel";
import type { DocxRangeEditFail, DocxRangeEditOptions } from "./docxRangeTypes";
import { sectionEndsWithin } from "./docxRangeIds";
import type { DocxModel } from "./docxModel";

/**
 * 跨段替换的检查（applyRangeEdit 与 checkRangeEdit 共用，规则完全一致）。依次：
 * 只读 → 端点（正文顶层段落、偏移不越界、顺序）→ 修订模式开时表达不了的结构（表格、分节符、
 * 要删的部分里有浮动对象）→ 锁定（isLocked 由调用方按修订模式给：关时带修订或批注的段落锁住；
 * 范围里任何一块锁住就整次拒绝，不跳过；表格自身的行 / 单元格修订也算）。
 * 文档编辑保护由调用方折成 readOnly / tracked（docxEditPolicy），worker 保存时再兜底（OFFICE_DOC_PROTECTED）。
 */

type DocxTableModel = Extract<DocxBlock, { kind: "table" }>;

export interface ResolvedRange {
  first: DocxParagraphModel;
  last: DocxParagraphModel;
  firstIndex: number;
  lastIndex: number;
  /** 首尾之间的块（段落与整张表格）。 */
  middle: DocxBlock[];
}

export function rangeFail(
  code: DocxRangeEditError,
  blockIds: readonly DocxBlockKey[] = [],
): DocxRangeEditFail {
  return { ok: false, code, blockIds: [...blockIds] };
}

/** 表格各单元格里的块（段落与嵌套表格）。 */
export function cellBlocks(table: DocxTableModel): DocxBlock[] {
  return table.rows.flatMap((row) =>
    row.cells.flatMap((cell) => cell.blocks ?? cell.paragraphs ?? []),
  );
}

function containsParagraph(blocks: readonly DocxBlock[], key: DocxBlockKey): boolean {
  return blocks.some((block) =>
    block.kind === "paragraph" ? block.id === key : containsParagraph(cellBlocks(block), key),
  );
}

/** 端点 → 正文顶层段落下标；表格或单元格里的段落是 OUTSIDE_BODY，找不到是 STALE_POINT。 */
function endpointIndex(model: DocxModel, key: DocxBlockKey): number | DocxRangeEditError {
  const index = model.blocks.findIndex((block) => block.id === key);
  if (index >= 0) {
    return model.blocks[index].kind === "paragraph" ? index : DOCX_RANGE_EDIT_ERROR.OUTSIDE_BODY;
  }
  return containsParagraph(model.blocks, key)
    ? DOCX_RANGE_EDIT_ERROR.OUTSIDE_BODY
    : DOCX_RANGE_EDIT_ERROR.STALE_POINT;
}

const validOffset = (block: DocxParagraphModel, offset: number) =>
  Number.isInteger(offset) && offset >= 0 && offset <= block.text.length;

export function resolveRange(
  model: DocxModel,
  range: DocxRange,
): ResolvedRange | DocxRangeEditFail {
  const firstIndex = endpointIndex(model, range.start.paragraphId);
  if (typeof firstIndex === "string") return rangeFail(firstIndex);
  const lastIndex = endpointIndex(model, range.end.paragraphId);
  if (typeof lastIndex === "string") return rangeFail(lastIndex);
  const first = model.blocks[firstIndex] as DocxParagraphModel;
  const last = model.blocks[lastIndex] as DocxParagraphModel;
  const reversed =
    firstIndex > lastIndex || (firstIndex === lastIndex && range.start.offset > range.end.offset);
  if (!validOffset(first, range.start.offset) || !validOffset(last, range.end.offset) || reversed) {
    return rangeFail(DOCX_RANGE_EDIT_ERROR.STALE_POINT);
  }
  return {
    first,
    last,
    firstIndex,
    lastIndex,
    middle: model.blocks.slice(firstIndex + 1, lastIndex),
  };
}

function tableLocked(
  table: DocxTableModel,
  isLocked: (block: DocxParagraphModel) => boolean,
): boolean {
  if (table.formatChange || table.rows.some(rowHasRevision)) return true;
  return cellBlocks(table).some((block) =>
    block.kind === "paragraph" ? isLocked(block) : tableLocked(block, isLocked),
  );
}

function lockedBlocks(r: ResolvedRange, options: DocxRangeEditOptions): DocxBlockKey[] {
  const touched = r.first === r.last ? [r.first] : [r.first, ...r.middle, r.last];
  return touched
    .filter((block) =>
      block.kind === "paragraph" ? options.isLocked(block) : tableLocked(block, options.isLocked),
    )
    .map((block) => block.id);
}

const hasAnchors = (block: DocxParagraphModel) => (block.anchors?.length ?? 0) > 0;

/** 修订写法表达不了的块：中间的表格与带浮动对象的段落、分节符所在段、要删部分里有浮动对象的端点段。 */
function untrackableBlocks(model: DocxModel, r: ResolvedRange, range: DocxRange): DocxBlockKey[] {
  const out = new Set<DocxBlockKey>();
  for (const block of r.middle) {
    if (block.kind === "table" || hasAnchors(block)) out.add(block.id);
  }
  for (const index of sectionEndsWithin(model.sections ?? [], r.firstIndex, r.lastIndex)) {
    out.add(model.blocks[index].id);
  }
  const { start, end } = range;
  if (r.first === r.last) {
    if (start.offset < end.offset && hasAnchors(r.first)) out.add(r.first.id);
  } else {
    if (start.offset < r.first.text.length && hasAnchors(r.first)) out.add(r.first.id);
    if (end.offset > 0 && hasAnchors(r.last)) out.add(r.last.id);
  }
  return [...out];
}

/** 通过时返回解析好的范围，否则返回拒绝。 */
export function validateRange(
  model: DocxModel,
  range: DocxRange,
  options: DocxRangeEditOptions,
): ResolvedRange | DocxRangeEditFail {
  if (options.readOnly) return rangeFail(DOCX_RANGE_EDIT_ERROR.READ_ONLY);
  const resolved = resolveRange(model, range);
  if ("ok" in resolved) return resolved;
  if (options.tracked) {
    const untrackable = untrackableBlocks(model, resolved, range);
    if (untrackable.length > 0) {
      return rangeFail(DOCX_RANGE_EDIT_ERROR.TRACKED_UNSUPPORTED, untrackable);
    }
  }
  const locked = lockedBlocks(resolved, options);
  return locked.length > 0 ? rangeFail(DOCX_RANGE_EDIT_ERROR.LOCKED, locked) : resolved;
}
