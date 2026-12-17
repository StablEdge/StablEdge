/**
 * xlsx.inspect：解析工作簿为前端 / Agent 可用的 JSON 模型（值、公式、样式、合并、尺寸、筛选、
 * 条件格式、图表）。写入路径在 xlsx-write*.mjs，这里只再导出 `applyXlsxChangeSet` 供 worker 入口分发。
 */

import JSZip from "jszip";
import { evaluateWorkbookFormulas } from "./xlsx-formula.mjs";
import { conditionalFormats, readSheetCharts } from "./xlsx-chart.mjs";
import {
  LEGACY_BUILTIN_NUM_FMTS,
  columnWidthPx,
  parseStylesXml,
  parseThemeMinorFont,
  rowHeightPx,
} from "./xlsx-styles-read.mjs";
import {
  WORKBOOK_PATH,
  WORKBOOK_RELS_PATH,
  attr,
  cellFormula,
  compareRefs,
  maxRowOf,
  readSharedStrings,
  sheetFormulaMap,
  sheetValueMap,
  splitCellRef,
  tagRe,
  toBuffer,
  workbookSheets,
} from "./xlsx-xml.mjs";

export { applyXlsxChangeSet } from "./xlsx-write.mjs";

const STYLES_PATH = "xl/styles.xml";
const THEME_PATH = "xl/theme/theme1.xml";
const MAX_INSPECT_CELLS = 40000;

async function readStyles(zip) {
  const xml = await zip.file(STYLES_PATH)?.async("string");
  return parseStylesXml(xml, { builtinNumFmts: LEGACY_BUILTIN_NUM_FMTS });
}

function rangeBox(ref) {
  const [startRaw, endRaw] = ref.toUpperCase().split(":");
  const start = splitCellRef(startRaw);
  const end = splitCellRef(endRaw ?? startRaw);
  return start && end ? { start, end, startRaw, endRaw: endRaw ?? startRaw } : null;
}

/** `<mergeCell ref>` → XlsxMergeRange[]（Canvas 会话的 layout 也用）。 */
export function mergeRanges(xml) {
  return [...xml.matchAll(/<mergeCell\b[^>]*\bref="([^"]+)"[^>]*\/?>/g)]
    .map((match) => {
      const ref = match[1].toUpperCase();
      const box = rangeBox(ref);
      if (!box) return null;
      const { start, end } = box;
      return {
        ref,
        startRef: box.startRaw,
        endRef: box.endRaw,
        rowIndex: Math.min(start.row, end.row) - 1,
        colIndex: Math.min(start.col, end.col),
        rowSpan: Math.abs(end.row - start.row) + 1,
        colSpan: Math.abs(end.col - start.col) + 1,
      };
    })
    .filter(Boolean);
}

function cellStyle(cellXml, styles) {
  const styleIndex = Number(attr(cellXml, "s"));
  return Number.isFinite(styleIndex) ? (styles.xfs[styleIndex] ?? null) : null;
}

function columnDimensions(xml) {
  return [...xml.matchAll(/<col\b[^>]*\/?>/g)]
    .map((match) => {
      const widthPx = columnWidthPx(attr(match[0], "width"));
      if (!widthPx) return null;
      return {
        minColIndex: Math.max(0, Number(attr(match[0], "min")) - 1),
        maxColIndex: Math.max(0, Number(attr(match[0], "max")) - 1),
        widthPx,
      };
    })
    .filter(Boolean);
}

function rowDimensions(xml) {
  return [...xml.matchAll(/<row\b[^>]*>/g)]
    .map((match) => {
      const heightPx = rowHeightPx(attr(match[0], "ht"));
      if (!heightPx) return null;
      return { rowIndex: Math.max(0, Number(attr(match[0], "r")) - 1), heightPx };
    })
    .filter(Boolean);
}

function sheetDefaults(xml) {
  const fmt = xml.match(/<sheetFormatPr\b[^>]*\/?>/)?.[0] ?? "";
  return {
    defaultRowHeightPx: rowHeightPx(attr(fmt, "defaultRowHeight")),
    defaultColWidthPx: columnWidthPx(attr(fmt, "defaultColWidth")),
  };
}

/** theme1.xml 的 minorFont（正文主题字体）：latin + 东亚字体。 */
async function readThemeFonts(zip) {
  return parseThemeMinorFont(await zip.file(THEME_PATH)?.async("string"));
}

/** `<autoFilter ref>` → XlsxAutoFilter（Canvas 会话的 layout 也用）。 */
export function autoFilterRange(xml) {
  const ref = attr(xml.match(/<autoFilter\b[^>]*>/)?.[0] ?? "", "ref");
  const box = ref ? rangeBox(ref) : null;
  if (!box) return null;
  const { start, end } = box;
  return {
    startRow: Math.min(start.row, end.row) - 1,
    endRow: Math.max(start.row, end.row) - 1,
    startCol: Math.min(start.col, end.col),
    endCol: Math.max(start.col, end.col),
  };
}

function sheetModel(sheet, xml, values, styles) {
  let maxRow = 0;
  let maxCol = 0;
  const cells = [];
  for (const match of xml.matchAll(tagRe("c", "g"))) {
    const ref = attr(match[0], "r").toUpperCase();
    const address = splitCellRef(ref);
    if (!address) continue;
    maxRow = Math.max(maxRow, address.row);
    maxCol = Math.max(maxCol, address.col + 1);
    if (cells.length < MAX_INSPECT_CELLS) {
      const formula = cellFormula(match[0]);
      cells.push({ ref, value: values.get(ref) ?? "", formula, style: cellStyle(match[0], styles) });
    }
  }
  return {
    sheetId: sheet.sheetId,
    name: sheet.name,
    rows: Math.max(maxRow, 1),
    cols: Math.max(maxCol, 1),
    cells: cells.sort((a, b) => compareRefs(a.ref, b.ref)),
    merges: mergeRanges(xml),
    columnWidths: columnDimensions(xml),
    rowHeights: rowDimensions(xml),
    autoFilter: autoFilterRange(xml),
    ...sheetDefaults(xml),
  };
}

export async function inspectXlsx(params) {
  const zip = await JSZip.loadAsync(toBuffer(params.xlsx_base64));
  const workbookXml = await zip.file(WORKBOOK_PATH)?.async("string");
  if (!workbookXml) throw new Error("workbook.xml not found");
  const relsXml = (await zip.file(WORKBOOK_RELS_PATH)?.async("string")) ?? "";
  const sharedStrings = await readSharedStrings(zip);
  const styles = await readStyles(zip);
  // 两遍解析：先建全工作簿的值/公式表，跨表求值（VLOOKUP/SUMIF 等常引用
  // 其它工作表；无缓存值的生成器产物只有这样才能算出显示值），再产出模型。
  const parsed = [];
  for (const sheet of workbookSheets(workbookXml, relsXml)) {
    const xml = await zip.file(sheet.path)?.async("string");
    if (!xml) continue;
    const values = sheetValueMap(xml, sharedStrings);
    parsed.push({ sheet, xml, name: sheet.name, values, formulas: sheetFormulaMap(xml), maxRow: maxRowOf(values) });
  }
  evaluateWorkbookFormulas(parsed);
  // 图表序列引用（如 '仪表板'!$B$9:$B$11）在求值后的全簿值表上解析。
  const valuesByName = new Map(parsed.map((entry) => [entry.name, entry.values]));
  // cellIs/expression 条件格式需要公式引擎的表对象逐格求值。
  const entryByName = new Map(parsed.map((entry) => [entry.name, entry]));
  // 工作簿默认字体：styles.xml fonts[0]（含大小），theme minorFont 提供
  // 拉丁/东亚族回退（Excel 用 minor 主题字体渲染未显式指定字体的单元格）。
  const themeFonts = await readThemeFonts(zip);
  const baseFont = styles.fonts[0] ?? {};
  const defaultFont = {
    defaultFontFamily: baseFont.fontFamily ?? themeFonts.latin,
    defaultFontEa: themeFonts.ea,
    defaultFontSize: baseFont.fontSize ?? null,
  };
  const sheets = [];
  for (const entry of parsed) {
    const model = { ...sheetModel(entry.sheet, entry.xml, entry.values, styles), ...defaultFont };
    model.conditionalFormats = conditionalFormats(entry.xml, { dxfs: styles.dxfs, sheet: entry, byName: entryByName });
    model.charts = await readSheetCharts(zip, entry.sheet.path, valuesByName);
    sheets.push(model);
  }
  return { sheets };
}
