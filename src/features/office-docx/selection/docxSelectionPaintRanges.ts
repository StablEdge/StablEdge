/**
 * 选区 → 要画高亮的 DOM Range：每段在每份副本里各一段（跨页段落两页都画，裁剪窗口只露出本页那几行），
 * 中间整张选中的表格按表格节点画。页眉页脚、文本框不在正文段落里，不会被画到。
 */
import type { DocxModel } from "../model/docxModel";
import { HEADER_FOOTER_LAYER_SELECTOR } from "../ui/docxHeaderFooterLayer";
import { DOCX_ANCHOR_SELECTOR, DOCX_PAGE_SELECTOR } from "./docxSelectionConstants";
import { domRangeIn, paragraphCopyMap } from "./docxSelectionDom";
import { rangeSlices, type DocxRangeSlice } from "./docxSelectionModel";
import type { DocxBlockKey, DocxRange } from "./docxSelectionTypes";

type CopyMap = Map<DocxBlockKey, HTMLElement[]>;

function isFollowing(a: Node, b: Node): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

/** 正文里的顶层表格（不含嵌套表、页眉页脚、文本框里的表、隐藏测量流）。 */
function bodyTables(root: HTMLElement): Element[] {
  return Array.from(root.querySelectorAll("table")).filter(
    (table) =>
      table.parentElement?.closest("table") == null &&
      table.closest(DOCX_PAGE_SELECTOR) !== null &&
      table.closest(HEADER_FOOTER_LAYER_SELECTOR) === null &&
      table.closest(DOCX_ANCHOR_SELECTOR) === null,
  );
}

/** 从 from 起按 step 方向找第一段选中的段落，取它靠近表格那一侧的副本。 */
function neighbourCopy(
  copies: CopyMap,
  slices: DocxRangeSlice[],
  from: number,
  step: number,
): Element | null {
  for (let i = from; i >= 0 && i < slices.length; i += step) {
    const slice = slices[i]!;
    if (slice.kind !== "paragraph") continue;
    const list = copies.get(slice.block.id) ?? [];
    return (step > 0 ? list[0] : list[list.length - 1]) ?? null;
  }
  return null;
}

export function selectionPaintRanges(
  root: HTMLElement,
  model: DocxModel,
  range: DocxRange,
): Range[] {
  const slices = rangeSlices(model, range);
  const copies = paragraphCopyMap(root);
  let tables: Element[] | null = null;
  const ranges: Range[] = [];
  slices.forEach((slice, i) => {
    if (slice.kind === "paragraph") {
      if (slice.to <= slice.from) return;
      for (const copy of copies.get(slice.block.id) ?? []) {
        ranges.push(domRangeIn(copy, slice.from, slice.to));
      }
      return;
    }
    // 连着几张表只在第一张处统一找一次：画前后两段之间的所有正文表格。
    if (i > 0 && slices[i - 1]!.kind === "table") return;
    const before = neighbourCopy(copies, slices, i - 1, -1);
    const after = neighbourCopy(copies, slices, i + 1, 1);
    tables ??= bodyTables(root);
    for (const table of tables) {
      if ((before && !isFollowing(before, table)) || (after && !isFollowing(table, after)))
        continue;
      const whole = document.createRange();
      whole.selectNodeContents(table);
      ranges.push(whole);
    }
  });
  return ranges;
}
