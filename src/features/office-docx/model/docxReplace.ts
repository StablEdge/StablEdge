/**
 * Word 查找替换（纯函数，不碰 DOM）。在给定模型的最终版文字上重新数命中再换，不依赖查找条防抖后的
 * 旧命中清单，所以连着按也不会换错位置。每一处都是一次 applyRangeEdit（段内范围 → 替换词），
 * 保存时随 rangeLog 回放成 docx_replace_range，直接改 / 修订模式、锁定、保护的口径与跨段编辑一致。
 *
 * - 只换正文顶层段落；表格单元格里的命中只计数（outsideBody），页眉页脚、批注不在模型正文里。
 * - 全部替换同一段里从前往后换：每换一处，用返回的光标（替换词末尾，后半段从这里接上）把同段
 *   后面命中的偏移接过去。替换词带换行时段落会被拆开，靠光标也能接到后半段所在的块。
 */
import type { DocxBlock } from "../../../generated/commands";
import { OFFICE_FIND_SCAN_LIMIT } from "../../office-find/constants";
import {
  findOffsetsInPrepared,
  normalizeQuery,
  prepareHaystack,
  type OfficeFindOptions,
} from "../../office-find/officeFindMatch";
import {
  DOCX_RANGE_EDIT_ERROR,
  type DocxPoint,
  type DocxRangeEditError,
} from "../selection/docxSelectionTypes";
import { cellBlocks, rangeFail, resolveRange } from "./docxRangeCheck";
import { applyRangeEdit, splitPastedText } from "./docxRangeEdit";
import type { DocxModel } from "./docxModel";
import type { DocxRangeEditFail, DocxRangeEditOk, DocxRangeEditOptions } from "./docxRangeTypes";
import type {
  DocxReplaceAllOutcome,
  DocxReplaceQuery,
  DocxReplaceTarget,
} from "./docxReplaceTypes";

export interface DocxReplaceAllResult extends DocxReplaceAllOutcome {
  model: DocxModel;
  /** 交给 history.recordText(before, after)：整次全部替换一步撤销。 */
  undo: { before: DocxModel; after: DocxModel };
}

function offsetsIn(text: string, needle: string, options: OfficeFindOptions, limit: number) {
  return findOffsetsInPrepared(prepareHaystack(text, options), needle, options.wholeWord, limit);
}

/** 表格（含嵌套表格）里的命中数：不能换，只计入 skipped.outsideBody。 */
function tableMatchCount(
  block: Extract<DocxBlock, { kind: "table" }>,
  needle: string,
  options: OfficeFindOptions,
  limit: number,
): number {
  let count = 0;
  for (const inner of cellBlocks(block)) {
    if (count >= limit) break;
    count +=
      inner.kind === "paragraph"
        ? offsetsIn(inner.text, needle, options, limit - count).length
        : tableMatchCount(inner, needle, options, limit - count);
  }
  return count;
}

/** 替换一个：在段落当前文字里重新数到第 ordinal 个再换。 */
export function replaceDocxMatch(
  model: DocxModel,
  target: DocxReplaceTarget,
  { query, options, replacement }: DocxReplaceQuery,
  edit: DocxRangeEditOptions,
): DocxRangeEditOk | DocxRangeEditFail {
  const needle = normalizeQuery(query, options);
  const at = { paragraphId: target.paragraphId, offset: 0 };
  const resolved = resolveRange(model, { start: at, end: at });
  if ("ok" in resolved) return rangeFail(resolved.code, [target.paragraphId]);
  const ordinal = target.ordinalInParagraph;
  const offset = needle
    ? offsetsIn(resolved.first.text, needle, options, ordinal + 1)[ordinal]
    : undefined;
  if (offset === undefined)
    return rangeFail(DOCX_RANGE_EDIT_ERROR.STALE_POINT, [target.paragraphId]);
  const range = {
    start: { paragraphId: target.paragraphId, offset },
    end: { paragraphId: target.paragraphId, offset: offset + needle.length },
  };
  return applyRangeEdit(model, range, splitPastedText(replacement), edit);
}

/** 全部替换：正文顶层段落按文档顺序换；被拒的那处跳过并按拒绝码计数，其余照换。 */
export function replaceAllDocxMatches(
  model: DocxModel,
  { query, options, replacement }: DocxReplaceQuery,
  edit: DocxRangeEditOptions,
  limit = OFFICE_FIND_SCAN_LIMIT,
): DocxReplaceAllResult {
  const needle = normalizeQuery(query, options);
  const skipped: Partial<Record<DocxRangeEditError, number>> = {};
  const skip = (code: DocxRangeEditError, count = 1) => {
    skipped[code] = (skipped[code] ?? 0) + count;
  };
  const texts = splitPastedText(replacement);
  let current = model;
  let found = 0;
  let replaced = 0;
  for (const block of needle ? model.blocks : []) {
    if (found >= limit) break;
    if (block.kind !== "paragraph") {
      const count = tableMatchCount(block, needle, options, limit - found);
      found += count;
      if (count > 0) skip(DOCX_RANGE_EDIT_ERROR.OUTSIDE_BODY, count);
      continue;
    }
    const offsets = offsetsIn(block.text, needle, options, limit - found);
    found += offsets.length;
    // 原文偏移 o → 当前模型里的位置：anchor + (o - consumed)。
    let anchor: DocxPoint = { paragraphId: block.id, offset: 0 };
    let consumed = 0;
    for (const offset of offsets) {
      const start = { paragraphId: anchor.paragraphId, offset: anchor.offset + offset - consumed };
      const end = { ...start, offset: start.offset + needle.length };
      const result = applyRangeEdit(current, { start, end }, texts, edit);
      if (!result.ok) {
        skip(result.code);
        continue;
      }
      current = result.model;
      replaced += 1;
      anchor = result.caret;
      consumed = offset + needle.length;
    }
  }
  return {
    model: current,
    undo: { before: model, after: current },
    replaced,
    skipped,
    truncated: found >= limit,
  };
}
