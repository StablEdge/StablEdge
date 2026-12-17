/**
 * 本地跨段范围编辑（纯函数，不碰 DOM、不写盘）。属主：范围编辑与保存写回会话。约定见接口.md §3。
 * 已有块的 key 编辑后不变；新拆出的段落用 newBlockKey 发 key；位置号只在保存时换算（docxRangeSave）。
 */
import type { DocxBlock } from "../../../generated/commands";
import type { DocxParagraphModel } from "../ui/review/docxReviewModel";
import type { DocxBlockKey, DocxPoint, DocxRange } from "../selection/docxSelectionTypes";
import { validateRange, type ResolvedRange } from "./docxRangeCheck";
import {
  DOCX_REPLACE_RANGE_KIND,
  PASTE_LINE_BREAK,
  type DocxReplaceRangeOpOf,
} from "./docxRangeConstants";
import { newBlockKeys, replaceBlocksInSections } from "./docxRangeIds";
import { appendRangeEntry } from "./docxRangeLog";
import {
  mergeAnchors,
  newTextRuns,
  paragraphFrom,
  sliceRuns,
  templateStyle,
} from "./docxRangeRuns";
import { trackedRangeBlocks } from "./docxRangeTracked";
import type { DocxModel } from "./docxModel";
import type { DocxRangeEditFail, DocxRangeEditOk, DocxRangeEditOptions } from "./docxRangeTypes";

export type { DocxRangeEditFail, DocxRangeEditOk, DocxRangeEditOptions } from "./docxRangeTypes";

/** 粘贴的纯文本拆成段落（每行一段）。 */
export function splitPastedText(text: string): string[] {
  return text.split(PASTE_LINE_BREAK);
}

interface EditPlan {
  start: number;
  end: number;
  texts: readonly string[];
  /** 新拆出的段落的 key（texts.length - 1 个）。 */
  newKeys: readonly DocxBlockKey[];
}

/**
 * 直接改：首尾合并，段落格式取末段；中间段、表格、分节符一并删掉。与 worker 一样末段元素保留，
 * 所以最后一块沿用末段的 key，前面新拆出的段落用 newKeys。
 */
function directRangeBlocks(r: ResolvedRange, plan: EditPlan): DocxParagraphModel[] {
  const { first, last } = r;
  const { start, end, texts, newKeys } = plan;
  const head = sliceRuns(first.runs, 0, start);
  const tail = sliceRuns(last.runs, end, last.text.length);
  const removed =
    first === last
      ? sliceRuns(first.runs, start, end)
      : [
          ...sliceRuns(first.runs, start, first.text.length),
          ...r.middle.flatMap((block) => (block.kind === "paragraph" ? block.runs : [])),
          ...sliceRuns(last.runs, 0, end),
        ];
  const style = templateStyle(removed, head, tail);
  const k = texts.length;
  const anchors = first === last ? last.anchors : mergeAnchors(first.anchors, last.anchors);
  return texts.map((text, i) => {
    const id = i === k - 1 ? last.id : newKeys[i];
    const runs = [
      ...(i === 0 ? head : []),
      ...newTextRuns(id, i, text, style),
      ...(i === k - 1 ? tail : []),
    ];
    const blockAnchors =
      k === 1 ? anchors : i === 0 ? first.anchors : i === k - 1 ? last.anchors : null;
    return paragraphFrom(last, id, runs, blockAnchors);
  });
}

/**
 * 编辑后光标：最后一段新文字的末尾（最终版偏移）。多段时新文字在末块开头；只有一段时，直接改或
 * 同段改前面是首段保留的 start 个字，修订模式跨段时前面只有被删的字（不占最终版偏移）。
 */
function caretOf(
  blocks: readonly DocxParagraphModel[],
  r: ResolvedRange,
  plan: EditPlan,
  tracked: boolean,
): DocxPoint {
  const paragraphId = blocks[blocks.length - 1].id;
  const lastText = plan.texts[plan.texts.length - 1];
  if (plan.texts.length > 1) return { paragraphId, offset: lastText.length };
  const lead = !tracked || r.first === r.last ? plan.start : 0;
  return { paragraphId, offset: lead + lastText.length };
}

/**
 * range 换成 paragraphs（[] 和 [""] 都是纯删除，["x"] 是输入替换，多段为多行粘贴）。
 * 光标处删空：原样返回（model 不变，调用方据此不记撤销）。
 */
export function applyRangeEdit(
  model: DocxModel,
  range: DocxRange,
  paragraphs: readonly string[],
  options: DocxRangeEditOptions,
): DocxRangeEditOk | DocxRangeEditFail {
  const resolved = validateRange(model, range, options);
  if ("ok" in resolved) return resolved;
  const texts = paragraphs.length > 0 ? paragraphs : [""];
  const start = range.start.offset;
  const end = range.end.offset;
  if (resolved.first === resolved.last && start === end && texts.length === 1 && !texts[0]) {
    return { ok: true, model, caret: range.start, undo: { before: model, after: model } };
  }
  const newKeys = newBlockKeys(model, resolved.last, texts.length - 1);
  const plan: EditPlan = { start, end, texts, newKeys };
  const { tracked } = options;
  const replaced = tracked
    ? trackedRangeBlocks({
        first: resolved.first,
        middle: resolved.middle.filter(
          (block): block is DocxParagraphModel => block.kind === "paragraph",
        ),
        last: resolved.last,
        start,
        end,
        texts,
        author: tracked.author,
        newKeys,
      })
    : directRangeBlocks(resolved, plan);
  const blocks: DocxBlock[] = [
    ...model.blocks.slice(0, resolved.firstIndex),
    ...replaced,
    ...model.blocks.slice(resolved.lastIndex + 1),
  ];
  const sections = replaceBlocksInSections(
    model.sections,
    resolved.firstIndex,
    resolved.lastIndex,
    replaced.length,
  );
  const op: DocxReplaceRangeOpOf = {
    kind: DOCX_REPLACE_RANGE_KIND,
    start: { paragraph_id: range.start.paragraphId, offset: start },
    end: { paragraph_id: range.end.paragraphId, offset: end },
    paragraphs: [...paragraphs],
    ...(tracked ? { tracked: { author: tracked.author } } : {}),
  };
  const keys = replaced.map((block) => block.id);
  const next = appendRangeEntry(model, { ...model, blocks, sections }, op, keys);
  return {
    ok: true,
    model: next,
    caret: caretOf(replaced, resolved, plan, tracked !== null),
    undo: { before: model, after: next },
  };
}

/** 只检查不改（菜单置灰、提示）；规则与 applyRangeEdit 一致。 */
export function checkRangeEdit(
  model: DocxModel,
  range: DocxRange,
  options: DocxRangeEditOptions,
): DocxRangeEditFail | null {
  const resolved = validateRange(model, range, options);
  return "ok" in resolved ? resolved : null;
}
