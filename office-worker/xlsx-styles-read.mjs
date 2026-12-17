/**
 * styles.xml / theme 的只读解析和行高列宽换算：inspect（xlsx.mjs）和 Canvas 会话（xlsx-session-open.mjs、
 * xlsx-session-layout.mjs）共用一份。改写样式在 xlsx-style-book.mjs。
 */

import { readDxfs } from "./xlsx-conditional-format.mjs";
import { attr, decodeXml, tagRe } from "./xlsx-xml.mjs";

/** 默认字体（11 号）的最大数字宽，列宽字符数按它换像素。 */
export const MAX_DIGIT_WIDTH_PX = 7;
const MIN_COLUMN_WIDTH_PX = 24;
const MIN_ROW_HEIGHT_PX = 16;
const PX_PER_INCH = 96;
const PT_PER_INCH = 72;
const COLUMN_WIDTH_UNITS = 256;
const ARGB_LENGTH = 8;

/** inspect 一直用的内置数字格式（日期类不在里面，旧编辑器保持原值展示）。 */
export const LEGACY_BUILTIN_NUM_FMTS = new Map([
  [1, "0"],
  [2, "0.00"],
  [3, "#,##0"],
  [4, "#,##0.00"],
  [9, "0%"],
  [10, "0.00%"],
]);

/** Canvas 会话用的内置数字格式（OOXML §18.8.30，含日期时间）。 */
export const BUILTIN_NUM_FMTS = new Map([
  ...LEGACY_BUILTIN_NUM_FMTS,
  [11, "0.00E+00"],
  [14, "yyyy-mm-dd"],
  [15, "d-mmm-yy"],
  [16, "d-mmm"],
  [17, "mmm-yy"],
  [18, "h:mm AM/PM"],
  [19, "h:mm:ss AM/PM"],
  [20, "h:mm"],
  [21, "h:mm:ss"],
  [22, "yyyy-mm-dd h:mm"],
  [37, "#,##0 ;(#,##0)"],
  [38, "#,##0 ;(#,##0)"],
  [39, "#,##0.00;(#,##0.00)"],
  [40, "#,##0.00;(#,##0.00)"],
  [45, "mm:ss"],
  [46, "[h]:mm:ss"],
  [47, "mm:ss.0"],
  [48, "##0.0E+0"],
  [49, "@"],
]);

export function xmlSection(xml, tag) {
  return xml.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`))?.[1] ?? "";
}

export function colorFromXml(xml) {
  const rgb = attr(xml, "rgb");
  if (!rgb) return null;
  const hex = rgb.length === ARGB_LENGTH ? rgb.slice(2) : rgb;
  return /^[0-9a-fA-F]{6}$/.test(hex) ? `#${hex}` : null;
}

/** 列宽（字符数）→ 像素，口径同 Excel 的「最大数字宽 7px」。 */
export function columnWidthPx(width) {
  if (width === "" || width === null || width === undefined) return null;
  const value = Number(width);
  return Number.isFinite(value) && value > 0
    ? Math.max(
        MIN_COLUMN_WIDTH_PX,
        Math.floor(((COLUMN_WIDTH_UNITS * value + Math.floor(128 / MAX_DIGIT_WIDTH_PX)) / COLUMN_WIDTH_UNITS) * MAX_DIGIT_WIDTH_PX),
      )
    : null;
}

/** 行高（磅）→ 像素。 */
export function rowHeightPx(heightPt) {
  if (heightPt === "" || heightPt === null || heightPt === undefined) return null;
  const value = Number(heightPt);
  return Number.isFinite(value) && value > 0 ? Math.max(MIN_ROW_HEIGHT_PX, Math.round((value * PX_PER_INCH) / PT_PER_INCH)) : null;
}

function borderSide(borderXml, side) {
  const sideXml = borderXml.match(tagRe(side))?.[0] ?? "";
  const style = attr(sideXml, "style");
  if (!style) return null;
  const colorXml = sideXml.match(/<color\b[^>]*\/?>/)?.[0] ?? "";
  return { style, color: colorFromXml(colorXml) };
}

function readFonts(xml) {
  return [...xmlSection(xml, "fonts").matchAll(tagRe("font", "g"))].map((match) => {
    const fontXml = match[0];
    const colorXml = fontXml.match(/<color\b[^>]*\/?>/)?.[0] ?? "";
    const nameXml = fontXml.match(/<name\b[^>]*\/?>/)?.[0] ?? "";
    return {
      bold: /<b\b/.test(fontXml),
      italic: /<i\b/.test(fontXml),
      underline: /<u\b/.test(fontXml),
      strike: /<strike\b/.test(fontXml),
      fontFamily: attr(nameXml, "val") || null,
      fontSize: Number(attr(fontXml.match(/<sz\b[^>]*\/?>/)?.[0] ?? "", "val")) || null,
      color: colorFromXml(colorXml),
    };
  });
}

/**
 * styles.xml → { fonts, fills, borders, xfs: XlsxCellStyle[], dxfs }。xml 为空时给空表。
 * builtinNumFmts：inspect 传 LEGACY_BUILTIN_NUM_FMTS（口径不变），会话用默认的 BUILTIN_NUM_FMTS。
 */
export function parseStylesXml(xml, { builtinNumFmts = BUILTIN_NUM_FMTS } = {}) {
  if (!xml) return { fonts: [], fills: [], borders: [], xfs: [], dxfs: [] };
  const numFmts = new Map(builtinNumFmts);
  for (const match of xml.matchAll(/<numFmt\b[^>]*\/?>/g)) {
    const id = Number(attr(match[0], "numFmtId"));
    const code = decodeXml(attr(match[0], "formatCode"));
    if (Number.isFinite(id) && code) numFmts.set(id, code);
  }
  const fonts = readFonts(xml);
  const fills = [...xmlSection(xml, "fills").matchAll(tagRe("fill", "g"))].map((match) => {
    const fgColor = match[0].match(/<fgColor\b[^>]*\/?>/)?.[0] ?? "";
    const bgColor = match[0].match(/<bgColor\b[^>]*\/?>/)?.[0] ?? "";
    return colorFromXml(fgColor) ?? colorFromXml(bgColor);
  });
  const borders = [...xmlSection(xml, "borders").matchAll(tagRe("border", "g"))].map((match) => ({
    top: borderSide(match[0], "top"),
    right: borderSide(match[0], "right"),
    bottom: borderSide(match[0], "bottom"),
    left: borderSide(match[0], "left"),
  }));
  const xfs = [...xmlSection(xml, "cellXfs").matchAll(tagRe("xf", "g"))].map((match) => {
    const xfXml = match[0];
    const alignmentXml = xfXml.match(/<alignment\b[^>]*\/?>/)?.[0] ?? "";
    return {
      ...(fonts[Number(attr(xfXml, "fontId"))] ?? {}),
      backgroundColor: fills[Number(attr(xfXml, "fillId"))] ?? null,
      border: borders[Number(attr(xfXml, "borderId"))] ?? null,
      numberFormat: numFmts.get(Number(attr(xfXml, "numFmtId"))) ?? null,
      wrapText: attr(alignmentXml, "wrapText") === "1",
      horizontalAlign: attr(alignmentXml, "horizontal") || null,
      verticalAlign: attr(alignmentXml, "vertical") || null,
    };
  });
  return { fonts, fills, borders, xfs, dxfs: readDxfs(xml) };
}

/** theme1.xml 的 minorFont（正文主题字体）：latin + 东亚字体。 */
export function parseThemeMinorFont(xml) {
  const minor = String(xml ?? "").match(/<a:minorFont>[\s\S]*?<\/a:minorFont>/)?.[0] ?? "";
  return {
    latin: attr(minor.match(/<a:latin\b[^>]*\/?>/)?.[0] ?? "", "typeface") || null,
    ea: attr(minor.match(/<a:ea\b[^>]*\/?>/)?.[0] ?? "", "typeface") || null,
  };
}
