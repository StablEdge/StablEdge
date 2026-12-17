import type { DocxBlock, DocxTableRow } from "../../../generated/commands";
import { DOCX_RUBY_TEXT_SELECTOR } from "../constants";
import { baselineRaisePxOf } from "./docxBaselineShift";

type DocxTableBlockModel = Extract<DocxBlock, { kind: "table" }>;

/**
 * 表格片段的裁剪窗口（未缩放 px）：跨页拆开的行。offsetPx = 片段顶部裁掉的高度（续片）；
 * heightPx = 露出的高度（本页放不下、在行内断开的片段；null = 到片段底）。
 */
export interface DocxTableClip {
  offsetPx: number;
  heightPx: number | null;
}

export interface LineBand {
  top: number;
  bottom: number;
}

/** 矩形高度不超过它的不算行带（px）。 */
const MIN_BAND_PX = 0.5;

/** 行里可断开的位置：text = 只按文字行；all = 没有文字的段落（空段、只有图的段）也各算一条行带。 */
export interface RowBandSets {
  text: LineBand[];
  all: LineBand[];
}

/**
 * 表格行里的行带（flow 坐标）：逐个文字节点取行矩形再按纵向重叠归并。
 * 不能对整行 selectNodeContents——那样会带上 td / 段落 div 的整块矩形，把所有行并成一条。
 * 文字矩形只是字形内容区；按所在元素的 line-height 以中线为准扩成整行高（CSS 半行距上下均分），
 * 这样「本页放得下」按整行算（y2 p21：WPS 只在本页留下整行放得下的行）。
 * 段落文字做过基线上移时（见 docxBaselineShift）run 自己的 line-height 是 0、字形中线也不在行盒中线：
 * 行高取所在段落的，中线按上移量还原。row = null（这一行不在行内断开）时没有行带。
 */
export function rowBandSets(row: HTMLElement | null, containerTop: number): RowBandSets {
  if (!row) return { text: [], all: [] };
  const text = textLineRects(row, containerTop);
  const empty: LineBand[] = [];
  for (const para of Array.from(row.querySelectorAll<HTMLElement>("[data-docx-para-id]"))) {
    if (para.textContent?.trim()) continue;
    const r = para.getBoundingClientRect();
    if (r.height > MIN_BAND_PX)
      empty.push({ top: r.top - containerTop, bottom: r.bottom - containerTop });
  }
  return { text: mergeBands(text), all: mergeBands([...text, ...empty]) };
}

/** 相邻行带重叠不到这么多（px）时算两条。 */
const BAND_OVERLAP_PX = 1;

/** 按纵向重叠归并成行带（重叠不到 1px 的算两条）。 */
function mergeBands(rects: LineBand[]): LineBand[] {
  const sorted = [...rects].sort((a, b) => a.top - b.top);
  const bands: LineBand[] = [];
  for (const r of sorted) {
    const last = bands[bands.length - 1];
    if (last && r.top < last.bottom - BAND_OVERLAP_PX)
      last.bottom = Math.max(last.bottom, r.bottom);
    else bands.push({ ...r });
  }
  return bands;
}

/**
 * 行在本页底 limit 处断开的位置（flow y）；from = 上一次断开的位置（null = 从行首）。
 * 先只按文字行断；文字行断不开时才把空段也当断点：一行里堆了整页高的空段、文字在最下面时，WPS 在空段之间
 * 断开（x5_inline_e42：首行 42 个空段，前文之后的本页余下部分留在本页，其余续排到下一页）。只认断在下一条
 * 文字行之前的空段断点：断在文字之后、让续片只剩空段的情形没有 WPS 实测，照原口径整行挤到下一页。
 * 文字行断得开时照旧按文字行断（w_f767873b 等真实文档按原口径不变差）。都断不开、已在页顶（force）时按
 * 文字行硬放一条（原口径）。
 */
export function rowCutAt(
  sets: RowBandSets,
  from: number | null,
  limit: number,
  force: boolean,
): number | null {
  // 断点取在相邻两条行带之间（行带可能重叠不到 1px）：按中线找断点之后的第一条。
  const startOf = (bands: readonly LineBand[]): number =>
    from === null ? 0 : bands.findIndex((band) => (band.top + band.bottom) / 2 > from);
  const attempt = (bands: readonly LineBand[], hard: boolean): number | null => {
    const start = bands.length < 2 ? -1 : startOf(bands);
    if (start < 0) return null;
    return rowCut(bands, start, limit, hard)?.cut ?? null;
  };
  const beforeNextText = (cut: number | null): number | null => {
    const next = sets.text[startOf(sets.text)];
    return cut !== null && next !== undefined && cut <= next.top + BAND_OVERLAP_PX ? cut : null;
  };
  return (
    attempt(sets.text, false) ??
    beforeNextText(attempt(sets.all, false)) ??
    (force ? attempt(sets.text, true) : null)
  );
}

/** 行里各文字节点按行高扩开的矩形（flow 坐标，未归并）。 */
function textLineRects(row: HTMLElement, containerTop: number): LineBand[] {
  const range = document.createRange();
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  const rects: LineBand[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim()) continue;
    // 注音字画在被注字上方、不占行（docxRuby）：行带只按被注字与行高算。
    if (node.parentElement?.closest(DOCX_RUBY_TEXT_SELECTOR)) continue;
    const raised = node.parentElement?.closest<HTMLElement>("[data-docx-line-raise]") ?? null;
    const lineBox = raised ?? node.parentElement;
    const lineHeight = lineBox
      ? Number.parseFloat(getComputedStyle(lineBox).lineHeight)
      : Number.NaN;
    const raise = baselineRaisePxOf(raised);
    range.selectNodeContents(node);
    for (const r of Array.from(range.getClientRects())) {
      if (r.height <= MIN_BAND_PX) continue;
      const half = Number.isFinite(lineHeight) ? Math.max(lineHeight, r.height) / 2 : r.height / 2;
      const mid = (r.top + r.bottom) / 2 - containerTop + raise;
      rects.push({ top: mid - half, bottom: mid + half });
    }
  }
  return rects;
}

/**
 * 行能否在行内跨页断开：cantSplit 不断；固定行高（exact）按不断处理（没有样例实测，保守）。
 * 其余行像 WPS 一样在行间断开，续排到下一页（y1–y3 p29 / p21 实测：首页排得下的行留在首页）。
 */
export function rowSplittable(row: DocxTableRow): boolean {
  return row.cantSplit !== true && row.heightRule !== "exact";
}

/** 跨页重复的标题行：单独一张表放在本页片段上方（不是分页单元、对照台不量）。 */
export function withRepeatedHeader(
  table: DocxTableBlockModel,
  headers: DocxTableRow[],
  pageIndex: number,
  top: number,
): { item: { block: DocxTableBlockModel; clip: null; repeat: true }; top: number } {
  const block = { ...table, id: `${table.id}-page${pageIndex}-header`, rows: headers };
  return { item: { block, clip: null, repeat: true }, top };
}

/** 表格开头连续的标题行（w:tblHeader）：跨页时在每页表格顶部重复。 */
export function headerRowsOf(table: DocxTableBlockModel): DocxTableRow[] {
  const rows: DocxTableRow[] = [];
  for (const row of table.rows) {
    if (row.header !== true) break;
    rows.push(row);
  }
  return rows;
}

/**
 * 在本页底 limit 以内能放下的最后一条行带之后的断点（两条行带的中线）。
 * 一条都放不下：force 时（已在页顶）硬放一条，否则返回 null；全部放得下也返回 null。
 */
export function rowCut(
  bands: readonly LineBand[],
  from: number,
  limit: number,
  force: boolean,
): { cut: number; next: number } | null {
  let k = from;
  while (k < bands.length && bands[k]!.bottom <= limit) k += 1;
  if (k === from && force) k = from + 1;
  if (k === from || k >= bands.length) return null;
  return { cut: (bands[k - 1]!.bottom + bands[k]!.top) / 2, next: k };
}
