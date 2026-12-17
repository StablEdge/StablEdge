import type {
  DocxBlock,
  DocxInspectResult,
  DocxTableRow,
  DocxTrackedChange,
} from "../../../generated/commands";
import {
  DOCX_PARAGRAPH_ESTIMATED_HEIGHT_TWIPS,
  DOCX_TABLE_ROW_ESTIMATED_HEIGHT_TWIPS,
} from "../constants";
import type { DocxBlockKey } from "../selection/docxSelectionTypes";
import type { DocxReplaceRangeOpOf } from "./docxRangeConstants";

/**
 * 一次跨段替换的记录（见 docxRangeLog / docxRangeSave）。op 的端点 paragraph_id 先记 key，保存时才换成
 * 那一刻 worker 看到的位置号；before / after 是不含日志的快照，用来算替换前后各段的文字改动。
 * 定义在这里而不是 range 系列文件：它和 DocxModel 互相引用，放在一处才不成环。
 */
export interface DocxRangeLogEntry {
  /** 替换前的模型（含当时还没落定的段落改动与修订人登记）。 */
  before: DocxModel;
  /** 替换后的模型：之后的段落改动对比它。 */
  after: DocxModel;
  op: DocxReplaceRangeOpOf;
  /** after 里顶替 start…end 这几段的块的 key，按文档顺序。 */
  replaced: readonly DocxBlockKey[];
}

export type DocxModel = DocxInspectResult & {
  /** 修订模式下改过的段落 → 修订人：保存时这些段落写成 w:ins / w:del（见 docxTrackedEdit）。 */
  trackedEdits?: Record<string, DocxTrackedChange>;
  /** 顶层块 key → 这份基线字节里的线上 id（assignDocxKeys 记下）。只通过 docxIdentity 的 toWireId / fromWireId 读。 */
  blockWireIds?: Readonly<Record<string, string>>;
  /** 跨段替换的操作日志，保存时按顺序回放（见 docxRangeLog / docxRangeSave）。 */
  rangeLog?: readonly DocxRangeLogEntry[];
};

export function cloneDocxModel(model: DocxModel): DocxModel {
  return {
    ...model,
    trackedEdits: model.trackedEdits ? { ...model.trackedEdits } : undefined,
    page: { ...model.page, margin: { ...model.page.margin } },
    blocks: model.blocks.map((block) =>
      block.kind === "paragraph"
        ? {
            ...block,
            style: { ...block.style },
            runs: block.runs.map((run) => ({ ...run, style: { ...run.style } })),
          }
        : {
            ...block,
            rows: block.rows.map((row) => ({
              ...row,
              cells: row.cells.map((cell) => ({ ...cell, style: { ...cell.style } })),
            })),
          },
    ),
    images: model.images.map((image) => ({ ...image })),
  };
}

export function updateDocxParagraph(
  model: DocxModel,
  paragraphId: string,
  text: string,
): DocxModel {
  return {
    ...model,
    blocks: model.blocks.map((block) => {
      if (block.kind !== "paragraph" || block.id !== paragraphId) return block;
      // 同步 runs，否则渲染用的是旧 runs，编辑后会“回退”。
      // 保留首个 run 的样式（字体/字号/颜色），把全部文本归入单个 run。
      const baseRun = block.runs[0];
      const runs = baseRun ? [{ ...baseRun, text }] : block.runs;
      return { ...block, text, runs };
    }),
  };
}

export function paginateDocxBlocks(model: DocxModel): DocxBlock[][] {
  const availableHeight = Math.max(
    DOCX_PARAGRAPH_ESTIMATED_HEIGHT_TWIPS,
    model.page.heightTwips - model.page.margin.topTwips - model.page.margin.bottomTwips,
  );
  const pages: DocxBlock[][] = [];
  let current: DocxBlock[] = [];
  let usedHeight = 0;

  for (const block of model.blocks) {
    if (block.kind === "table") {
      const tablePages = paginateTableBlock(block, availableHeight, usedHeight);
      for (const part of tablePages) {
        if (part.newPageBefore && current.length > 0) {
          pages.push(current);
          current = [];
          usedHeight = 0;
        }
        if (part.block.rows.length === 0) continue;
        current.push(part.block);
        usedHeight += part.height;
        if (part.endsPage) {
          pages.push(current);
          current = [];
          usedHeight = 0;
        }
      }
      continue;
    }

    const blockHeight = estimateParagraphHeight(block);
    if (current.length > 0 && usedHeight + blockHeight > availableHeight) {
      pages.push(current);
      current = [];
      usedHeight = 0;
    }
    current.push(block);
    usedHeight += blockHeight;
  }

  if (current.length > 0) pages.push(current);
  return pages.length > 0 ? pages : [[]];
}

type DocxTableBlock = Extract<DocxBlock, { kind: "table" }>;

interface TablePagePart {
  block: DocxTableBlock;
  height: number;
  newPageBefore: boolean;
  endsPage: boolean;
}

function paginateTableBlock(
  block: DocxTableBlock,
  availableHeight: number,
  initialUsedHeight: number,
): TablePagePart[] {
  const parts: TablePagePart[] = [];
  let rows: DocxTableRow[] = [];
  let rowsHeight = 0;
  let usedHeight = initialUsedHeight;
  let fragmentIndex = 0;

  const flush = (endsPage: boolean) => {
    if (rows.length === 0) return;
    parts.push({
      block: { ...block, id: `${block.id}-part${fragmentIndex}`, rows },
      height: rowsHeight,
      newPageBefore: false,
      endsPage,
    });
    fragmentIndex += 1;
    rows = [];
    rowsHeight = 0;
    usedHeight = endsPage ? 0 : usedHeight + rowsHeight;
  };

  for (const row of block.rows) {
    const rowHeight = estimateTableRowHeight(row);
    const wouldOverflow = usedHeight + rowsHeight + rowHeight > availableHeight;
    if (wouldOverflow && rows.length > 0) {
      flush(true);
    } else if (wouldOverflow && usedHeight > 0) {
      parts.push({
        block: { ...block, id: `${block.id}-break${fragmentIndex}`, rows: [] },
        height: 0,
        newPageBefore: true,
        endsPage: false,
      });
      usedHeight = 0;
    }
    rows.push(row);
    rowsHeight += rowHeight;
  }

  if (rows.length > 0) {
    parts.push({
      block: { ...block, id: `${block.id}-part${fragmentIndex}`, rows },
      height: rowsHeight,
      newPageBefore: false,
      endsPage: false,
    });
  }

  return parts;
}

function estimateParagraphHeight(block: Extract<DocxBlock, { kind: "paragraph" }>): number {
  const style = block.style;
  const maxRunSize = Math.max(...block.runs.map((run) => run.style.sizeHalfPt ?? 0), 0);
  const fontTwips = Math.max(180, (maxRunSize || 21) * 10);
  const lineHeight =
    style.lineRule === "exact" || style.lineRule === "atLeast"
      ? (style.lineTwips ?? fontTwips)
      : fontTwips * ((style.lineTwips ?? 240) / 240);
  const lineCount = Math.max(1, Math.ceil(block.text.length / 64));
  return Math.max(
    DOCX_PARAGRAPH_ESTIMATED_HEIGHT_TWIPS,
    (style.marginTopTwips ?? 0) + lineCount * lineHeight + (style.marginBottomTwips ?? 0),
  );
}

function estimateTableRowHeight(row: DocxTableRow): number {
  return Math.max(
    DOCX_TABLE_ROW_ESTIMATED_HEIGHT_TWIPS,
    ...row.cells.map((cell) => {
      const fontHalfPt = cell.style?.sizeHalfPt ?? 18;
      const fontTwips = Math.max(160, fontHalfPt * 10);
      const widthTwips = Math.max(720, cell.style?.widthTwips ?? 1440);
      const charsPerLine = Math.max(4, Math.floor(widthTwips / Math.max(70, fontHalfPt * 5.2)));
      const lineCount = Math.max(1, Math.ceil(cell.text.length / charsPerLine));
      return (
        lineCount * fontTwips +
        (cell.style?.paddingTopTwips ?? 0) +
        (cell.style?.paddingBottomTwips ?? 0) +
        fontTwips * 1.7
      );
    }),
  );
}
