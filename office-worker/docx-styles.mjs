import {
  attr,
  borderSizeEighthPt,
  currentProps,
  emptyNodeXml,
  mergeStyle,
  nodeXml,
  nodes,
  normalizeHex,
} from "./docx-xml.mjs";
import { parseParagraphStyle, parseRunStyle, shadingColorOf, themeColorKey } from "./docx-theme.mjs";

// 底纹颜色的解析在 docx-theme.mjs（段落底纹也用），这里照旧导出给单元格 / 表格样式。
export { shadingColorOf };
import { concatTabLayers, finalParagraphLayoutFields, finalRunLayoutFields } from "./docx-layout-props.mjs";

/** 段落样式逐层合并：制表位拼接（clear 留到 finalParagraphStyle 结算），其余字段后层覆盖前层。 */
export function mergeParagraphStyles(...styles) {
  const merged = mergeStyle(...styles);
  const tabs = concatTabLayers(...styles);
  if (tabs) merged.tabs = tabs;
  else delete merged.tabs;
  return merged;
}

const BORDER_SIDES = ["top", "left", "bottom", "right", "insideH", "insideV"];

export function parseBorderEdge(edgeXml, theme) {
  if (!edgeXml) return null;
  const style = attr(edgeXml, "val");
  if (style === "nil" || style === "none") return { style, color: null, size: null };
  const direct = normalizeHex(attr(edgeXml, "color"));
  const themeName = attr(edgeXml, "themeColor");
  // 颜色优先级：显式色 → 主题色 → auto(自动色)。OOXML 的 auto/缺省边框色即“自动”，
  // 其值取主题的 dk1（text1/正文深色，文档 theme1.xml 自带，通常为黑），按参数解析而非写死。
  const color =
    (direct && direct !== "AUTO" ? direct : "") ||
    theme.get(themeColorKey(themeName)) ||
    theme.get("dk1") ||
    null;
  return {
    style: style || "single",
    color: color || null,
    size: borderSizeEighthPt(edgeXml, null),
  };
}

export function parseBordersBlock(bordersXml, theme) {
  const sides = {};
  if (!bordersXml) return sides;
  for (const side of BORDER_SIDES) {
    const edge = parseBorderEdge(emptyNodeXml(bordersXml, side), theme);
    if (edge) sides[side] = edge;
  }
  return sides;
}

export function parseCellMarginBlock(marginXml) {
  const out = {};
  if (!marginXml) return out;
  for (const side of ["top", "right", "bottom", "left"]) {
    const sideXml = emptyNodeXml(marginXml, side);
    // 没写的边沿用上一层（y1 partial：只写上下时左右仍是 108），不能当 0。
    if (!sideXml) continue;
    const value = Number(attr(sideXml, "w"));
    if (Number.isFinite(value) && value > 0) out[side] = value;
    if (Number.isFinite(value) && value === 0) out[side] = 0;
  }
  return out;
}

function parseTableStyle(styleXml, theme) {
  const tblPr = currentProps(styleXml, "tblPr");
  const basePPr = currentProps(styleXml, "pPr");
  const conditional = {};
  for (const m of styleXml.matchAll(
    /<w:tblStylePr\b[^>]*\bw:type="([^"]+)"[^>]*>[\s\S]*?<\/w:tblStylePr>/g,
  )) {
    const tcPr = currentProps(m[0], "tcPr");
    const pPr = currentProps(m[0], "pPr");
    conditional[m[1]] = {
      borders: parseBordersBlock(nodeXml(tcPr, "tcBorders"), theme),
      shd: shadingColorOf(emptyNodeXml(tcPr, "shd"), theme),
      run: parseRunStyle(currentProps(m[0], "rPr"), theme),
      align: attr(emptyNodeXml(pPr, "jc"), "val") || undefined,
      cellMargins: parseCellMarginBlock(nodeXml(tcPr, "tcMar")),
    };
  }
  return {
    basedOn: attr(emptyNodeXml(styleXml, "basedOn"), "val"),
    tblBorders: parseBordersBlock(nodeXml(tblPr, "tblBorders"), theme),
    cellMargins: parseCellMarginBlock(nodeXml(tblPr, "tblCellMar")),
    baseRun: parseRunStyle(currentProps(styleXml, "rPr"), theme),
    baseParagraph: parseParagraphStyle(basePPr, theme),
    baseAlign: attr(emptyNodeXml(basePPr, "jc"), "val") || undefined,
    conditional,
    rowBandSize: Number(attr(emptyNodeXml(tblPr, "tblStyleRowBandSize"), "val")) || 1,
    colBandSize: Number(attr(emptyNodeXml(tblPr, "tblStyleColBandSize"), "val")) || 1,
  };
}

function emptyTableStyle() {
  return {
    tblBorders: {},
    cellMargins: {},
    baseRun: {},
    baseParagraph: {},
    baseAlign: undefined,
    conditional: {},
    rowBandSize: 1,
    colBandSize: 1,
  };
}

function mergeConditional(base, item) {
  const out = { ...base };
  for (const [type, cond] of Object.entries(item)) {
    const prev = base[type] ?? {};
    out[type] = {
      borders: { ...(prev.borders ?? {}), ...(cond.borders ?? {}) },
      shd: cond.shd ?? prev.shd ?? null,
      run: mergeStyle(prev.run, cond.run),
      align: cond.align ?? prev.align,
      cellMargins: { ...(prev.cellMargins ?? {}), ...(cond.cellMargins ?? {}) },
    };
  }
  return out;
}

export function parseStyles(stylesXml, theme) {
  const styles = new Map();
  const tableStyles = new Map();
  const defaultsXml = nodeXml(stylesXml, "docDefaults");
  const defaultRun = parseRunStyle(currentProps(defaultsXml, "rPr"), theme);
  const defaultParagraph = parseParagraphStyle(currentProps(defaultsXml, "pPr"), theme);
  for (const styleXml of nodes(stylesXml, "style").map((m) => m[0])) {
    const id = attr(styleXml, "styleId");
    if (!id) continue;
    const type = attr(styleXml, "type");
    if (type === "table") tableStyles.set(id, parseTableStyle(styleXml, theme));
    styles.set(id, {
      type,
      default: attr(styleXml, "default") === "1",
      basedOn: attr(emptyNodeXml(styleXml, "basedOn"), "val"),
      run: parseRunStyle(currentProps(styleXml, "rPr"), theme),
      paragraph: parseParagraphStyle(currentProps(styleXml, "pPr"), theme),
    });
  }
  const resolving = new Set();
  function resolve(id) {
    const item = styles.get(id);
    if (!item || resolving.has(id)) return { run: {}, paragraph: {} };
    resolving.add(id);
    const base = resolve(item.basedOn);
    resolving.delete(id);
    return {
      run: mergeStyle(base.run, item.run),
      paragraph: mergeParagraphStyles(base.paragraph, item.paragraph),
    };
  }
  let normalRun = {};
  let normalParagraph = {};
  let defaultParagraphStyleId = "";
  for (const [id, item] of styles) {
    if (item.type === "paragraph" && item.default) {
      defaultParagraphStyleId = id;
      const resolved = resolve(id);
      normalRun = resolved.run;
      normalParagraph = resolved.paragraph;
      break;
    }
  }
  const baseRun = mergeStyle(defaultRun, normalRun);
  const baseParagraph = mergeParagraphStyles(defaultParagraph, normalParagraph);

  const resolvingTable = new Set();
  function resolveTable(id) {
    const item = tableStyles.get(id);
    if (!item || resolvingTable.has(id)) return emptyTableStyle();
    resolvingTable.add(id);
    const base = item.basedOn ? resolveTable(item.basedOn) : emptyTableStyle();
    resolvingTable.delete(id);
    return {
      tblBorders: { ...base.tblBorders, ...item.tblBorders },
      cellMargins: { ...base.cellMargins, ...item.cellMargins },
      baseRun: mergeStyle(base.baseRun, item.baseRun),
      baseParagraph: mergeParagraphStyles(base.baseParagraph, item.baseParagraph),
      baseAlign: item.baseAlign ?? base.baseAlign,
      conditional: mergeConditional(base.conditional, item.conditional),
      rowBandSize: item.rowBandSize ?? base.rowBandSize,
      colBandSize: item.colBandSize ?? base.colBandSize,
    };
  }
  let defaultTableStyleId = null;
  for (const [id, item] of styles) {
    if (item.type === "table" && item.default) {
      defaultTableStyleId = id;
      break;
    }
  }
  return {
    defaultRun: baseRun,
    defaultParagraph: baseParagraph,
    // 默认段落样式的 id（没写 pStyle 的段落就是它；contextualSpacing 比较「同样式」用）。
    defaultParagraphStyleId,
    resolve,
    resolveTable,
    hasTableStyle: (id) => tableStyles.has(id),
    defaultTableStyleId,
  };
}

export function styleIdFrom(pPr, tag) {
  return attr(emptyNodeXml(pPr, tag), "val");
}

/**
 * 合并后的四个字体槽位 → 输出字段：
 * - fontFamily：主字体 = eastAsia ?? ascii ?? hAnsi（决定 CJK 字形与行高度量，与改动前同口径）；
 * - latinFontFamily：ascii ?? hAnsi（西文段用）；hAnsiFontFamily 仅在与 ascii 不同时输出；
 * - csFontFamily：复杂文种（阿拉伯 / 希伯来 / 泰文等）字体，仅在有值时输出；
 * - fontHint：仅 w:hint 显式为 eastAsia / cs 时输出。
 */
export function runFontFields(merged) {
  const latin = merged.asciiFont ?? merged.hAnsiFont ?? null;
  const out = {
    fontFamily: merged.eastAsiaFont ?? latin,
    latinFontFamily: latin,
  };
  if (merged.hAnsiFont && merged.asciiFont && merged.hAnsiFont !== merged.asciiFont) {
    out.hAnsiFontFamily = merged.hAnsiFont;
  }
  if (merged.csFont) out.csFontFamily = merged.csFont;
  if (merged.fontHint === "eastAsia" || merged.fontHint === "cs") out.fontHint = merged.fontHint;
  return out;
}

export function finalRunStyle(...styles) {
  const merged = mergeStyle(...styles);
  const fonts = runFontFields(merged);
  return {
    bold: Boolean(merged.bold),
    italic: Boolean(merged.italic),
    underline: Boolean(merged.underline),
    // 下划线类型与颜色（只在有下划线时输出）：single / double / thick / dotted / dash / wave / words 等。
    ...(merged.underline
      ? { underlineStyle: merged.underlineStyle ?? "single", underlineColor: merged.underlineColor || null }
      : {}),
    fontFamily: fonts.fontFamily,
    latinFontFamily: fonts.latinFontFamily,
    color: merged.color ?? "",
    sizeHalfPt: merged.sizeHalfPt ?? null,
    ...fonts,
    ...finalRunLayoutFields(merged),
  };
}

export function finalParagraphStyle(...styles) {
  const merged = mergeParagraphStyles(...styles);
  return {
    align: merged.align || "left",
    marginTopTwips: merged.marginTopTwips ?? null,
    marginBottomTwips: merged.marginBottomTwips ?? null,
    lineTwips: merged.lineTwips ?? null,
    lineRule: merged.lineRule ?? null,
    leftIndentTwips: merged.leftIndentTwips ?? null,
    rightIndentTwips: merged.rightIndentTwips ?? null,
    firstLineIndentTwips: merged.firstLineIndentTwips ?? null,
    leftIndentChars: merged.leftIndentChars ?? null,
    rightIndentChars: merged.rightIndentChars ?? null,
    firstLineIndentChars: merged.firstLineIndentChars ?? null,
    hangingIndentTwips: merged.hangingIndentTwips ?? null,
    hangingIndentChars: merged.hangingIndentChars ?? null,
    pageBreakBefore: merged.pageBreakBefore ?? null,
    pageBreakAfter: null,
    keepNext: merged.keepNext ?? null,
    keepLines: merged.keepLines ?? null,
    snapToGrid: merged.snapToGrid ?? null,
    widowControl: merged.widowControl ?? null,
    // 段落底纹：只在有填充色时输出（老快照、老宿主不受影响）。
    ...(merged.shadingColor ? { shadingColor: merged.shadingColor } : {}),
    ...finalParagraphLayoutFields(merged),
  };
}
