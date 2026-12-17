import type { DocxBlock, DocxRun } from "../../../generated/commands";
import type { DocxPageItem } from "./docxPaginationUnits";

/**
 * 页眉 / 页脚里的 STYLEREF 域（worker 已把样式名解析成样式 id，正文里被引用的样式的段落带 style.styleId）。
 * 按 Word 的规则：本页有这个样式的段落时取本页第一段（\l 取最后一段）；本页没有时往前找，取前面最近的一段。
 * 本节前面都没有时显示文件里存的值（不跨节往前找，也不往后找）。WPS 不支持 STYLEREF，这里不跟 WPS。
 */

export interface DocxStyleRefText {
  first: string;
  last: string;
}

/** 一页上各样式 id 对应的 STYLEREF 文字。 */
export type DocxPageStyleRefs = ReadonlyMap<string, DocxStyleRefText>;

/** 页眉页脚各套的绘制数据（结构上与 DocxHeaderFooterPartView 一致，这里只读块）。 */
interface PartBlocks {
  blocks: DocxBlock[];
  frames: { frame: { blocks: DocxBlock[] } }[];
}
interface ChromeParts {
  draw?: {
    header: Partial<Record<string, PartBlocks>>;
    footer: Partial<Record<string, PartBlocks>>;
  };
}

function eachRun(blocks: DocxBlock[], visit: (run: DocxRun) => void): void {
  for (const block of blocks) {
    if (block.kind === "table") {
      for (const row of block.rows) {
        for (const cell of row.cells)
          eachRun([...(cell.paragraphs ?? []), ...(cell.blocks ?? [])], visit);
      }
      continue;
    }
    block.runs.forEach(visit);
    for (const anchor of block.anchors ?? []) eachRun(anchor.blocks ?? [], visit);
  }
}

/** 本节页眉 / 页脚里 STYLEREF 引用的样式 id（没有时为空集合）。 */
export function chromeStyleRefIds(chrome: ChromeParts | null): ReadonlySet<string> {
  const ids = new Set<string>();
  const parts = chrome?.draw
    ? [...Object.values(chrome.draw.header), ...Object.values(chrome.draw.footer)]
    : [];
  for (const part of parts) {
    if (!part) continue;
    const lists = [part.blocks, ...part.frames.map((placed) => placed.frame.blocks)];
    for (const blocks of lists) {
      eachRun(blocks, (run) => {
        if (run.field?.kind === "styleRef" && run.field.argument) ids.add(run.field.argument);
      });
    }
  }
  return ids;
}

/** 段落在 STYLEREF 里显示的文字：段落文字去掉尾部空白（编号不算，同 Word 缺省）。 */
function refText(block: Extract<DocxBlock, { kind: "paragraph" }>): string {
  return block.text.replace(/\s+$/u, "");
}

/** 各页上被引用样式的 STYLEREF 文字（本页没有时沿用前面最近的一段）。 */
export function pageStyleRefs(
  pages: DocxPageItem[][],
  ids: ReadonlySet<string>,
): DocxPageStyleRefs[] {
  const carry = new Map<string, string>();
  return pages.map((items) => {
    const onPage = new Map<string, DocxStyleRefText>();
    for (const { block, clip, repeat } of items) {
      // 从上一页接过来的后半段不算本页的段落。
      if (repeat || block.kind !== "paragraph" || (clip && !clip.first)) continue;
      const id = block.style.styleId;
      if (!id || !ids.has(id)) continue;
      const text = refText(block);
      const hit = onPage.get(id);
      if (hit) hit.last = text;
      else onPage.set(id, { first: text, last: text });
    }
    const out = new Map<string, DocxStyleRefText>();
    for (const id of ids) {
      const here = onPage.get(id);
      const before = carry.get(id);
      if (here) {
        out.set(id, here);
        carry.set(id, here.last);
      } else if (before !== undefined) {
        out.set(id, { first: before, last: before });
      }
    }
    return out;
  });
}
