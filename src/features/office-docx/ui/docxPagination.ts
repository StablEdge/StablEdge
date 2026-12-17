import type { DocxBlock, DocxTableRow } from "../../../generated/commands";
import { docxLineEngineEnabled } from "../linebreak/paragraphLines";
import { fitSlack, lineCutBetween, measureLineBoxes, paragraphFitBottom } from "./docxLineBoxes";
import { rowTopBorderPx } from "./docxTableCells";
import { DocxFloatFlow } from "./docxPaginationFloat";
import {
  headerRowsOf,
  rowBandSets,
  rowCutAt,
  rowSplittable,
  withRepeatedHeader,
  type RowBandSets,
} from "./docxTablePagination";
import {
  borderBoxPart,
  indexBlocks,
  measureUnits,
  type DocxPageItem,
  type DocxPaginationOptions,
  type DocxParagraphBlockModel,
  type DocxTableBlockModel,
  type MeasuredUnit,
} from "./docxPaginationUnits";

export type { DocxClipWindow, DocxPageItem, DocxPaginationOptions } from "./docxPaginationUnits";

const EPS = 0.5;
/**
 * 固定行距的行放不放得下：WPS 不留余量，只留浮点误差（y47_hf_yh9 / yh14：固定 12pt 的行，行盒底超出正文区底
 * 0.04pt / 0.15pt 就挪到下一页）。与自然行盒口径同一个值（见 fitSlack）。
 */
const EXACT_FIT_SLACK = 0.01;

/**
 * 用真实 DOM 测量结果分页，并按真实行盒拆分跨页段落。页首段落的段前（WPS 实测 y35）：
 * - blocks 的第一段（文档第一段；每节各自分页，所以也是分节后的第一段）：加。
 * - 带「段前分页」的段落（pageBreakBefore，或分页符在本段文字之前）：options.breakKeepsBefore 时加。
 * - 前一段以分页符结尾、排不下自然落到页首的段落：不加。
 * 加段前的页首段落：页的起点上移一个段前（测量流里段前在段落盒之外），页项标 keepBefore；
 * 段前要先减去前一段的段后时段落带 data-docx-top-before（y44）。
 * 带边框的段落（data-docx-border-box="页首多出的高度 段末边框的高度"，px）：一组同边框的段落里排到页首的
 * 那段要重画上边框，页的起点相应上移（y43）；段末的下边框要和末行一起放得下。
 * contentHeight：正文区高；各页不一样高时（页眉页脚挤占，见 docxHeaderFooter）传「第几页 → 高」。
 * 浮动表格按页面定位（见 docxPaginationFloat）：绕排时一页分成表上、表下两块，表上那块排满时不换页而是接到表下
 * （closePage 的「换块」）；两块之间断开不计孤行控制（x13：表上留两行、表下一行）。
 */
export function paginateMeasuredFlow(
  blocks: DocxBlock[],
  measureRoot: HTMLElement,
  contentHeight: number | ((pageIndex: number) => number),
  options: DocxPaginationOptions = {},
): DocxPageItem[][] {
  const containerTop = measureRoot.getBoundingClientRect().top;
  const unitEls = Array.from(measureRoot.querySelectorAll<HTMLElement>("[data-docx-unit]"));
  if (unitEls.length === 0) return [blocks.map((block) => ({ block, clip: null }))];

  const { paragraphById, tableById } = indexBlocks(blocks);
  const units = measureUnits(unitEls, containerTop);

  const pages: DocxPageItem[][] = [];
  const pageHeightOf = (index: number) =>
    typeof contentHeight === "number" ? contentHeight : contentHeight(index);
  /** 正在排的这一块的高（整页，或绕排时的表上 / 表下）。 */
  let contentHeightPx = pageHeightOf(0);
  const floats = new DocxFloatFlow(units, options.pageInsets ?? null);
  let current: { item: DocxPageItem; top: number }[] = [];
  let fragmentByTable = new Map<
    string,
    { fragment: DocxTableBlockModel; item: DocxPageItem; origin: number }
  >();
  const tablesSeen = new Set<string>();
  const rowHeights = new Map<string, number>();
  const splitRows = docxLineEngineEnabled();
  const keepsBefore = new Set<string>();
  /** 本段排在页首且保留段前：返回页的起点（段落盒顶再上移一个段前）。 */
  const startWithBefore = (unit: MeasuredUnit): number => {
    keepsBefore.add(unit.blockId);
    const before = unit.el.dataset.docxTopBefore ?? getComputedStyle(unit.el).marginTop;
    return unit.top - (Number.parseFloat(before) || 0);
  };
  const topGrow = new Map<string, number>();
  const leadsBlocks = units[0].kind === "p" && units[0].blockId === blocks[0]?.id;
  let pageStart = leadsBlocks ? startWithBefore(units[0]) : units[0].top;
  let forceBreakAfter = false;

  /** 换页；绕排时表上那块排满只换到表下（force = 分页符等一定换页）。返回是否真的换了页。 */
  const closePage = (force = false): boolean => {
    if (!force && floats.above) {
      contentHeightPx = floats.enterBelow(current.length);
      fragmentByTable = new Map();
      return false;
    }
    const region = floats.endPage();
    const regionHead = region ? current[region.index] : undefined;
    if (region && regionHead) regionHead.item.regionTopPx = region.top;
    const first = current[0]?.item;
    const leading = first?.clip?.first !== false;
    if (first && leading && keepsBefore.has(first.block.id)) first.keepBefore = true;
    pages.push(current.map((c) => c.item));
    contentHeightPx = pageHeightOf(pages.length);
    current = [];
    fragmentByTable = new Map();
    return true;
  };

  /** 把这一项（连同标了与下段同页的前文）挤到下一页 / 表下。返回是否真的换了页。 */
  const breakBeforeUnit = (unitTop: number): boolean => {
    if (floats.above) {
      closePage();
      pageStart = unitTop;
      return false;
    }
    const moved: { item: DocxPageItem; top: number }[] = [];
    while (current.length > 0) {
      const last = current[current.length - 1];
      const block = last.item.block;
      if (block.kind === "paragraph" && block.style.keepNext === true && last.item.clip === null) {
        moved.unshift(current.pop()!);
      } else {
        break;
      }
    }
    if (current.length === 0 && moved.length > 0) {
      current = moved;
      closePage();
      pageStart = unitTop;
      return true;
    }
    closePage();
    current = moved;
    const head = moved[0];
    pageStart = head ? head.top - (topGrow.get(head.item.block.id) ?? 0) : unitTop;
    return true;
  };

  const pushWhole = (block: DocxBlock, top: number) => {
    current.push({ item: { block, clip: null }, top });
  };

  const placeParagraph = (unit: MeasuredUnit, block: DocxParagraphBlockModel): void => {
    const style = block.style;
    // 固定行距按整行行盒判断放不放得下（y17），其余行距按自然行盒；引擎关闭时照旧按字形矩形。整段放得下时不量。
    const exact = style.lineRule === "exact" && Boolean(style.lineTwips);
    const whole = unit.bottom - pageStart <= contentHeightPx;
    const lines = whole ? [] : measureLineBoxes(unit.el, containerTop, splitRows, exact);
    const slack = exact ? EXACT_FIT_SLACK : fitSlack(lines, EPS);
    const splittable = style.keepLines !== true && lines.length > 1;
    const minKeep = style.widowControl === false ? 1 : 2;
    const grow = topGrow.get(block.id) ?? 0;
    const fitBottom = paragraphFitBottom(lines, unit.bottom, borderBoxPart(unit.el, 1));
    let fragStart = unit.top;
    let lineStartIdx = 0;
    let movedToNewPage = false;
    /** 段落剩下的部分整个放进本页：还没拆过就是整段，否则是最后一片。 */
    const pushRest = (): void => {
      if (lineStartIdx === 0) return pushWhole(block, unit.top);
      const offsetPx = fragStart - unit.top;
      const clip = { offsetPx, heightPx: unit.bottom - fragStart, first: false, last: true };
      current.push({ item: { block, clip }, top: fragStart });
    };
    for (;;) {
      if (fitBottom - pageStart <= contentHeightPx + slack) return pushRest();
      if (!splittable) {
        if (current.length === 0 || movedToNewPage) {
          pushWhole(block, unit.top);
          return;
        }
        movedToNewPage = breakBeforeUnit(unit.top - grow);
        continue;
      }
      // 绕排时表上、表下之间断开不计孤行控制。
      const keep = floats.above ? 1 : minKeep;
      let k = lineStartIdx;
      while (k < lines.length && lines[k].bottom - pageStart <= contentHeightPx + slack) k += 1;
      let fitCount = k - lineStartIdx;
      const remainAfter = lines.length - k;
      if (remainAfter > 0 && remainAfter < keep) fitCount -= keep - remainAfter;
      if (lineStartIdx === 0 && fitCount < keep && !movedToNewPage) {
        if (current.length === 0) {
          pushWhole(block, unit.top);
          return;
        }
        movedToNewPage = breakBeforeUnit(unit.top - grow);
        continue;
      }
      // 表下那块不是页首：续片一行都放不下（含孤行控制）时换页，不硬放（x10：表下放得下一行、另一行
      // 放不下，两行一起到下一页）。
      if (fitCount <= 0 && lineStartIdx > 0 && floats.belowEmpty(current.length)) {
        closePage();
        pageStart = fragStart;
        continue;
      }
      const cutIdx = lineStartIdx + Math.max(1, fitCount);
      if (cutIdx >= lines.length) return pushRest();
      const cut = lineCutBetween(lines[cutIdx - 1], lines[cutIdx]);
      current.push({
        item: {
          block,
          clip: {
            offsetPx: fragStart - unit.top,
            heightPx: cut - fragStart,
            first: lineStartIdx === 0,
            last: false,
          },
        },
        top: fragStart,
      });
      closePage();
      pageStart = cut;
      fragStart = cut;
      lineStartIdx = cutIdx;
    }
  };

  /** 行放进本页的表格片段。from = 本页露出部分的起点（flow y，续片）；to = 在行内断开的位置。 */
  const appendRow = (
    table: DocxTableBlockModel,
    unit: MeasuredUnit,
    row: DocxTableRow,
    from: number | null,
    to: number | null,
  ) => {
    let entry = fragmentByTable.get(table.id);
    if (!entry) {
      // 不是表格的第一个片段：标题行在本页顶部重复（标题行自己跨页时不重复）。
      // 表下那块还在同一页，不重复标题行。
      const headers = tablesSeen.has(table.id) && !floats.below ? headerRowsOf(table) : [];
      if (headers.length > 0 && !headers.includes(row)) {
        current.push(withRepeatedHeader(table, headers, pages.length, unit.top));
      }
      tablesSeen.add(table.id);
      const fragment = {
        ...table,
        id: `${table.id}-page${pages.length}`,
        rows: [] as DocxTableRow[],
      };
      // 片段首行多画一条上边框（测量流里没有）：origin = 片段坐标 0 对应的测量流 y。
      const origin = unit.top - (table.rows[0] === row ? 0 : rowTopBorderPx(row));
      const offsetPx = from === null ? 0 : from - origin;
      const clip = offsetPx > 0 ? { offsetPx, heightPx: 0, first: false, last: true } : null;
      entry = { fragment, item: { block: fragment, clip }, origin };
      fragmentByTable.set(table.id, entry);
      current.push({ item: entry.item, top: from ?? unit.top });
    }
    entry.fragment.rows.push(row);
    if (to === null) return;
    const offsetPx = entry.item.clip?.offsetPx ?? 0;
    entry.item.clip = {
      offsetPx,
      heightPx: to - entry.origin - offsetPx,
      first: false,
      last: false,
    };
  };

  /** 重复标题行占的高度（按测量流里的行高）。 */
  const headerHeight = (table: DocxTableBlockModel, row: DocxTableRow): number => {
    const headers = headerRowsOf(table);
    if (headers.includes(row)) return 0;
    return headers.reduce((sum, h) => sum + (rowHeights.get(`${table.id}:${h.id}`) ?? 0), 0);
  };

  /** 浮动表格的首行：按页面定位定下怎么排（见 docxPaginationFloat）。绕排时整张表作一项放进本页。 */
  const startFloat = (unit: MeasuredUnit, table: DocxTableBlockModel): void => {
    const planAt = (fresh: boolean) =>
      floats.plan(table, unit.top - pageStart, contentHeightPx, pages.length, fresh);
    let plan = planAt(false);
    if (plan?.kind === "nextPage") {
      breakBeforeUnit(unit.top);
      plan = planAt(true);
    }
    if (plan?.kind === "shift") floats.noteShift(table.id, pages.length, plan.want);
    if (plan?.kind !== "wrap") return;
    current.push({ item: { block: table, clip: null, float: { topPx: plan.top } }, top: unit.top });
    tablesSeen.add(table.id);
    const wrap = floats.startWrap(table.id, plan, contentHeightPx);
    // 后文在测量流里接在表底：页的起点下移一个表高，后文就从表格原来的起点接着排。
    pageStart += wrap.height;
    contentHeightPx = wrap.above;
  };

  const placeTableRow = (unit: MeasuredUnit): void => {
    const table = tableById.get(unit.blockId);
    if (!table) return;
    const row = table.rows.find((candidate) => candidate.id === unit.rowId);
    if (!row) return;
    const limit = () => pageStart + contentHeightPx + EPS;
    // 行带只在这一行本页放不下时才量（逐文字节点取矩形，长表格里绝大多数行用不到）。
    let bands: RowBandSets | null = null;
    const rowEl = splitRows && rowSplittable(row) ? unit.el : null;
    const bandSets = (): RowBandSets => (bands ??= rowBandSets(rowEl, containerTop));
    let from: number | null = null;
    let moved = false;
    // WPS 缺省允许行跨页：本页放得下的文字行留在本页，其余续排到下一页（y1–y3 跨页行）。
    for (;;) {
      if (unit.bottom <= limit()) break;
      const atTop: boolean = current.length === 0 || moved || from !== null;
      const cut = rowCutAt(bandSets(), from, limit(), atTop);
      if (cut === null) {
        if (atTop) break;
        moved = breakBeforeUnit(unit.top);
        if (moved) pageStart -= headerHeight(table, row);
        continue;
      }
      appendRow(table, unit, row, from, cut);
      const shift = floats.takeShift(table.id, pages.length, cut - pageStart, contentHeightPx);
      const entry = fragmentByTable.get(table.id);
      if (entry && shift > 0) entry.item.shiftPx = shift;
      const newPage = closePage();
      pageStart = cut - (newPage ? headerHeight(table, row) : 0);
      from = cut;
    }
    appendRow(table, unit, row, from, null);
  };

  for (const unit of units) {
    if (unit.kind === "t") rowHeights.set(`${unit.blockId}:${unit.rowId}`, unit.bottom - unit.top);
    else if (unit.el.dataset.docxBorderBox) topGrow.set(unit.blockId, borderBoxPart(unit.el, 0));
  }
  for (const unit of units) {
    const para = unit.kind === "p" ? paragraphById.get(unit.blockId) : undefined;
    const breakBefore = forceBreakAfter || (para?.style.pageBreakBefore ?? false);
    // 分页符写在文字之前的段落本来就在页首（前一段刚分过页）：分页符前的空行独占一页（WPS 实测 tdf154478）。
    const blankLead =
      para?.style.leadingPageBreak === true && (forceBreakAfter || current.length === 0);
    forceBreakAfter = false;
    if (breakBefore && current.length > 0) {
      closePage(true);
      pageStart = unit.top;
    }
    if (blankLead) closePage(true);
    if (current.length === 0 && options.breakKeepsBefore && para?.style.pageBreakBefore === true) {
      pageStart = startWithBefore(unit);
    }
    if (current.length === 0) pageStart -= topGrow.get(unit.blockId) ?? 0;
    if (unit.kind === "t") {
      const table = tableById.get(unit.blockId);
      if (table && !tablesSeen.has(table.id)) startFloat(unit, table);
      if (!floats.isFloated(unit.blockId)) placeTableRow(unit);
      continue;
    }
    if (!para) continue;
    placeParagraph(unit, para);
    if (para.style.pageBreakAfter === true) forceBreakAfter = true;
  }

  if (current.length > 0) closePage(true);
  return pages.length > 0 ? pages : [blocks.map((block) => ({ block, clip: null }))];
}
