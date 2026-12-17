import type { DocxBlock } from "../../../generated/commands";
import { resolvePageFields, type DocxPageNumbers } from "./docxHeaderFooterParts";
import type { DocxPageItem } from "./docxPaginationUnits";

/**
 * 正文里的页码域（PAGE / NUMPAGES / SECTIONPAGES，worker 标在 run.field 上）：WPS 导出时按所在页重算，
 * 同一个段落在不同页显示不同的数。分页测量仍按文件里存的旧值（宽度差一两个字符，不影响分页）。
 */

function blockHasField(block: DocxBlock): boolean {
  if (block.kind === "table") {
    return block.rows.some((row) =>
      row.cells.some((cell) =>
        [...(cell.paragraphs ?? []), ...(cell.blocks ?? [])].some(blockHasField),
      ),
    );
  }
  return (
    block.runs.some((run) => Boolean(run.field)) ||
    (block.anchors ?? []).some((anchor) => (anchor.blocks ?? []).some(blockHasField))
  );
}

/** 正文里有没有页码域（没有时各页不用逐块重算）。 */
export function blocksHavePageFields(blocks: DocxBlock[]): boolean {
  return blocks.some(blockHasField);
}

/**
 * 一页的分页单元里的页码域换成本页的值；正在编辑的段落保持文件里存的值（编辑读回的文字要与 run 一致）。
 * 没有变化时返回原数组。
 */
export function resolvePageItemFields(
  items: DocxPageItem[],
  numbers: DocxPageNumbers,
  editingParagraphId: string | null,
): DocxPageItem[] {
  let changed = false;
  const out = items.map((item) => {
    if (item.block.id === editingParagraphId) return item;
    const block = resolvePageFields([item.block], numbers)[0]!;
    if (block === item.block) return item;
    changed = true;
    return { ...item, block };
  });
  return changed ? out : items;
}
