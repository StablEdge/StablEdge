import type { DocxBlock } from "../../../generated/commands";

/** 分页的数据形状（页项、裁剪窗口），以及把测量流里的分页单元读成坐标。分页规则本身在 docxPagination。 */

/**
 * 跨页拆分的裁剪窗口（未缩放 px）。段落：相对段落 border-box 顶。
 * 表格片段（行内跨页）：offsetPx = 片段首行顶部裁掉的高度；last = 露到片段底（heightPx 不用）。
 */
export interface DocxClipWindow {
  offsetPx: number;
  heightPx: number;
  first: boolean;
  last: boolean;
}

export interface DocxPageItem {
  block: DocxBlock;
  clip: DocxClipWindow | null;
  /** 跨页重复的标题行（w:tblHeader）：不是分页单元、对照台不量。 */
  repeat?: boolean;
  /** 排在页首的段落保留段前（见 paginateMeasuredFlow）；其余页首段落不加段前。 */
  keepBefore?: boolean;
  /** 浮动表格（见 docxPaginationFloat）：不占正文流，画在正文区 y = topPx 处。 */
  float?: { topPx: number };
  /** 整页放不下的浮动表格照行内跨页排时本页这一片：往下挪着画（px），不影响其余内容的位置。 */
  shiftPx?: number;
  /** 从本项起排在浮动表格下方：从正文区 y = regionTopPx 处接着排。 */
  regionTopPx?: number;
}

export interface DocxPaginationOptions {
  /** 带「段前分页」的段落排在页首时保留段前（随 compatibilityMode，见 docxBreakKeepsSpaceBefore）。 */
  breakKeepsBefore?: boolean;
  /** 第几页 → 上下页边（px）：浮动表格按页面定位要用；不传时浮动表格照行内表格排。 */
  pageInsets?: (pageIndex: number) => { top: number; bottom: number };
}

export type DocxTableBlockModel = Extract<DocxBlock, { kind: "table" }>;
export type DocxParagraphBlockModel = Extract<DocxBlock, { kind: "paragraph" }>;

/** 测量流里的一个分页单元（段落或表格行）；top / bottom 相对测量流顶（未缩放 px）。 */
export interface MeasuredUnit {
  kind: "p" | "t";
  blockId: string;
  rowId: string;
  top: number;
  bottom: number;
  el: HTMLElement;
}

export function indexBlocks(blocks: readonly DocxBlock[]) {
  const paragraphById = new Map<string, DocxParagraphBlockModel>();
  const tableById = new Map<string, DocxTableBlockModel>();
  for (const block of blocks) {
    if (block.kind === "paragraph") paragraphById.set(block.id, block);
    else tableById.set(block.id, block);
  }
  return { paragraphById, tableById };
}

export function measureUnits(
  unitEls: readonly HTMLElement[],
  containerTop: number,
): MeasuredUnit[] {
  return unitEls.map((el) => {
    const key = el.dataset.docxUnit ?? "";
    const rect = el.getBoundingClientRect();
    const sep = key.indexOf(":");
    const kind = key.slice(0, sep) as "p" | "t";
    const rest = key.slice(sep + 1);
    // 段落：其余整段是块 id；表格行：块 id 与行 id 以第一个冒号分开。
    const rowSep = kind === "t" ? rest.indexOf(":") : rest.length;
    return {
      kind,
      blockId: rest.slice(0, rowSep),
      rowId: rest.slice(rowSep + 1),
      top: rect.top - containerTop,
      bottom: rect.bottom - containerTop,
      el,
    };
  });
}

/** data-docx-border-box="页首多出的高度 段末边框的高度"（px）里的第 part 个数；没写为 0。 */
export const borderBoxPart = (el: HTMLElement, part: 0 | 1): number =>
  Number(el.dataset.docxBorderBox?.split(" ")[part]) || 0;
