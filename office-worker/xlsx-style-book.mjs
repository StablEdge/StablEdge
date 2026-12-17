/**
 * styles.xml 的读改写：字体 / 填充 / 边框 / 数字格式 / cellXfs 各存一份原始 XML 数组，
 * 打补丁时按「改完的 XML 串」去重——同样的样式只追加一次，避免批量改格时 styles.xml 膨胀。
 * 只追加不删除：旧条目可能还被别的格引用，索引必须稳定。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { setOpenAttr } from "./xlsx-sheet-rows.mjs";
import { CONTENT_TYPES_PATH, WORKBOOK_RELS_PATH, attr, decodeXml, escapeXmlAttr, tagRe } from "./xlsx-xml.mjs";

export const STYLES_PATH = "xl/styles.xml";
const STYLES_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml";
const STYLES_REL_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles";
const SPREADSHEET_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
/** 自定义数字格式 id 从 164 起（0–163 留给内置格式）。 */
const FIRST_CUSTOM_NUM_FMT_ID = 164;
const COLOR_RE = /^#?([0-9a-fA-F]{6})$/;
const MAX_FONT_SIZE_PT = 409;
const BORDER_SIDES = Object.freeze(["left", "right", "top", "bottom", "diagonal"]);
/** CT_Font 子元素的顺序（OOXML §18.8.22，乱序 Excel 会报修复）。 */
const FONT_ORDER = Object.freeze([
  "b", "i", "strike", "condense", "extend", "outline", "shadow", "u", "vertAlign", "sz", "color", "name", "family", "charset", "scheme",
]);
/** 常用内置数字格式代码 → id（OOXML §18.8.30）；不在表里的按自定义格式追加。 */
const BUILTIN_NUM_FMT_IDS = new Map([
  ["general", 0], ["0", 1], ["0.00", 2], ["#,##0", 3], ["#,##0.00", 4], ["0%", 9], ["0.00%", 10], ["0.00e+00", 11],
  ["# ?/?", 12], ["# ??/??", 13], ["mm-dd-yy", 14], ["d-mmm-yy", 15], ["d-mmm", 16], ["mmm-yy", 17], ["h:mm am/pm", 18],
  ["h:mm:ss am/pm", 19], ["h:mm", 20], ["h:mm:ss", 21], ["m/d/yy h:mm", 22], ["@", 49],
]);
const MINIMAL_STYLES =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="${SPREADSHEET_NS}">` +
  '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

const SECTIONS = Object.freeze([
  { key: "fonts", container: "fonts", child: "font" },
  { key: "fills", container: "fills", child: "fill" },
  { key: "borders", container: "borders", child: "border" },
  { key: "xfs", container: "cellXfs", child: "xf" },
]);

function sectionRe(container) {
  return new RegExp(`<${container}\\b[^>]*?(?:/>|>([\\s\\S]*?)</${container}>)`);
}

/** 没有 styles.xml 时补一份最小样式表，连同 content type 与 workbook 关系；只在 saveStyleBook 时才写。 */
function writeMinimalStylesPart(parts, xml) {
  parts.write(STYLES_PATH, xml);
  const types = parts.read(CONTENT_TYPES_PATH) ?? "";
  if (types && !types.includes('PartName="/xl/styles.xml"')) {
    const override = `<Override PartName="/xl/styles.xml" ContentType="${STYLES_CONTENT_TYPE}"/>`;
    parts.write(CONTENT_TYPES_PATH, types.replace("</Types>", () => `${override}</Types>`));
  }
  const rels = parts.read(WORKBOOK_RELS_PATH) ?? "";
  if (rels && !rels.includes(STYLES_REL_TYPE)) {
    const ids = [...rels.matchAll(/\bId="rId(\d+)"/g)].map((m) => Number(m[1]));
    const rel = `<Relationship Id="rId${Math.max(0, ...ids) + 1}" Type="${STYLES_REL_TYPE}" Target="styles.xml"/>`;
    parts.write(WORKBOOK_RELS_PATH, rels.replace("</Relationships>", () => `${rel}</Relationships>`));
  }
}

/** 读 styles.xml（没有就按最小样式表算）。纯读，不写任何部件。 */
export function loadStyleBook(parts) {
  const existing = parts.read(STYLES_PATH);
  const xml = existing || MINIMAL_STYLES;
  const book = { xml, missing: !existing, numFmts: new Map(), nextNumFmtId: FIRST_CUSTOM_NUM_FMT_ID, added: { numFmts: [] } };
  for (const { key, container, child } of SECTIONS) {
    const body = xml.match(sectionRe(container))?.[1] ?? "";
    book[key] = [...body.matchAll(tagRe(child, "g"))].map((m) => m[0]);
    book.added[key] = 0;
  }
  if (book.xfs.length === 0) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, "styles.xml has no cellXfs");
  for (const m of xml.matchAll(/<numFmt\b[^>]*\/>/g)) {
    const id = Number(attr(m[0], "numFmtId"));
    book.numFmts.set(decodeXml(attr(m[0], "formatCode")), id);
    book.nextNumFmtId = Math.max(book.nextNumFmtId, id + 1);
  }
  return book;
}

function intern(book, key, xml) {
  const found = book[key].indexOf(xml);
  if (found >= 0) return found;
  book[key].push(xml);
  book.added[key] += 1;
  return book[key].length - 1;
}

export function argb(color, field) {
  const m = String(color).trim().match(COLOR_RE);
  if (!m) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, `${field} must be RRGGBB, got ${color}`);
  return `FF${m[1].toUpperCase()}`;
}

function childMap(xml, tag) {
  const inner = xml.replace(new RegExp(`^<${tag}\\b[^>]*?(?:/>|>)`), "").replace(new RegExp(`</${tag}>$`), "");
  return new Map([...inner.matchAll(/<(\w+)\b[^>]*\/>|<(\w+)\b[^>]*>[\s\S]*?<\/\2>/g)].map((m) => [m[1] ?? m[2], m[0]]));
}

function patchFont(fontXml, style) {
  const children = childMap(fontXml, "font");
  const toggle = (tag, on) => {
    if (on === true) children.set(tag, `<${tag}/>`);
    else if (on === false) children.delete(tag);
  };
  toggle("b", style.bold);
  toggle("i", style.italic);
  toggle("strike", style.strike);
  toggle("u", style.underline);
  if (style.font_size_pt !== undefined) {
    const size = Number(style.font_size_pt);
    if (!(size >= 1 && size <= MAX_FONT_SIZE_PT)) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, "font_size_pt must be 1..409");
    children.set("sz", `<sz val="${size}"/>`);
  }
  if (style.font_color !== undefined) {
    if (style.font_color === "") children.delete("color");
    else children.set("color", `<color rgb="${argb(style.font_color, "font_color")}"/>`);
  }
  if (style.font_name !== undefined) {
    const name = String(style.font_name).trim();
    if (!name) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, "font_name must not be empty");
    children.set("name", `<name val="${escapeXmlAttr(name)}"/>`);
    // 带 scheme 的字体由主题决定字形，不去掉的话改了字体名也不生效。
    children.delete("scheme");
    children.delete("charset");
    children.delete("family");
  }
  const ordered = FONT_ORDER.filter((tag) => children.has(tag)).map((tag) => children.get(tag));
  const rest = [...children.keys()].filter((tag) => !FONT_ORDER.includes(tag)).map((tag) => children.get(tag));
  return `<font>${[...ordered, ...rest].join("")}</font>`;
}

function fillXml(color) {
  if (color === "") return '<fill><patternFill patternType="none"/></fill>';
  return `<fill><patternFill patternType="solid"><fgColor rgb="${argb(color, "fill_color")}"/><bgColor indexed="64"/></patternFill></fill>`;
}

/** sides：{ left, right, top, bottom } 为 true 的边设细实线，false 的边清掉，undefined 的不动。 */
function patchBorder(borderXml, sides) {
  const children = childMap(borderXml ?? "<border/>", "border");
  const open = (borderXml ?? "<border>").match(/^<border\b[^>]*?(?=\/?>)/)[0];
  for (const side of BORDER_SIDES.slice(0, 4)) {
    if (sides[side] === true) children.set(side, `<${side} style="thin"><color auto="1"/></${side}>`);
    else if (sides[side] === false) children.set(side, `<${side}/>`);
  }
  const body = BORDER_SIDES.map((side) => children.get(side) ?? `<${side}/>`).join("");
  return `${open}>${body}</border>`;
}

function numFmtId(book, code) {
  const text = String(code).trim();
  if (!text) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, "num_fmt must not be empty");
  const builtin = BUILTIN_NUM_FMT_IDS.get(text.toLowerCase());
  if (builtin !== undefined) return builtin;
  if (book.numFmts.has(text)) return book.numFmts.get(text);
  const id = book.nextNumFmtId;
  book.nextNumFmtId += 1;
  book.numFmts.set(text, id);
  book.added.numFmts.push(`<numFmt numFmtId="${id}" formatCode="${escapeXmlAttr(text)}"/>`);
  return id;
}

function patchAlignment(xfXml, style) {
  if (style.h_align === undefined && style.v_align === undefined && style.wrap_text === undefined) return xfXml;
  const open = xfXml.match(/^<xf\b[^>]*?(?=\/?>)/)[0];
  const children = childMap(xfXml, "xf");
  let alignment = children.get("alignment")?.match(/^<alignment\b[^>]*?(?=\/?>)/)?.[0] ?? "<alignment";
  if (style.h_align !== undefined) alignment = setOpenAttr(`${alignment}/>`, "horizontal", style.h_align === "general" ? null : style.h_align).slice(0, -2);
  if (style.v_align !== undefined) alignment = setOpenAttr(`${alignment}/>`, "vertical", style.v_align).slice(0, -2);
  if (style.wrap_text !== undefined) alignment = setOpenAttr(`${alignment}/>`, "wrapText", style.wrap_text ? "1" : null).slice(0, -2);
  children.set("alignment", `${alignment}/>`);
  const ordered = ["alignment", "protection", "extLst"].filter((tag) => children.has(tag)).map((tag) => children.get(tag));
  return `${setOpenAttr(`${open}>`, "applyAlignment", "1")}${ordered.join("")}</xf>`;
}

/** 在第 `xfIndex` 个 cellXf 上打补丁，返回新的 xf 索引（相同结果复用已有条目）。 */
export function patchXf(book, xfIndex, style, sides) {
  const base = book.xfs[xfIndex] ? xfIndex : 0;
  const original = book.xfs[base];
  let xf = original;
  const set = (name, value) => {
    const open = xf.match(/^<xf\b[^>]*?\/?>/)[0];
    xf = `${setOpenAttr(open, name, value)}${xf.slice(open.length)}`;
  };
  const fontKeys = ["bold", "italic", "underline", "strike", "font_name", "font_size_pt", "font_color"];
  if (fontKeys.some((key) => style[key] !== undefined)) {
    set("fontId", String(intern(book, "fonts", patchFont(book.fonts[Number(attr(xf, "fontId")) || 0] ?? "<font/>", style))));
    set("applyFont", "1");
  }
  if (style.fill_color !== undefined) {
    set("fillId", String(intern(book, "fills", fillXml(style.fill_color))));
    set("applyFill", "1");
  }
  if (sides && Object.values(sides).some((v) => v !== undefined)) {
    set("borderId", String(intern(book, "borders", patchBorder(book.borders[Number(attr(xf, "borderId")) || 0], sides))));
    set("applyBorder", "1");
  }
  if (style.num_fmt !== undefined) {
    set("numFmtId", String(numFmtId(book, style.num_fmt)));
    set("applyNumberFormat", "1");
  }
  const expanded = xf.endsWith("/>") ? `${xf.slice(0, -2)}></xf>` : xf;
  const next = patchAlignment(expanded, style).replace(/><\/xf>$/, "/>");
  return next === original ? base : intern(book, "xfs", next);
}

function writeSection(xml, container, children) {
  const re = sectionRe(container);
  const block = `<${container} count="${children.length}">${children.join("")}</${container}>`;
  return xml.replace(re, () => block);
}

/** 有追加时写回 styles.xml。 */
export function saveStyleBook(parts, book) {
  const changed = SECTIONS.some(({ key }) => book.added[key] > 0) || book.added.numFmts.length > 0;
  if (!changed) return;
  let xml = book.xml;
  for (const { key, container } of SECTIONS) if (book.added[key] > 0) xml = writeSection(xml, container, book[key]);
  if (book.added.numFmts.length > 0) {
    const existing = [...xml.matchAll(/<numFmt\b[^>]*\/>/g)].map((m) => m[0]);
    const all = [...existing, ...book.added.numFmts];
    const block = `<numFmts count="${all.length}">${all.join("")}</numFmts>`;
    xml = sectionRe("numFmts").test(xml) ? xml.replace(sectionRe("numFmts"), () => block) : xml.replace(/<fonts\b/, () => `${block}<fonts`);
  }
  if (book.missing) writeMinimalStylesPart(parts, xml);
  else parts.write(STYLES_PATH, xml);
}
