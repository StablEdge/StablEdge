/**
 * drawing XML 的通用小工具和形状外观（设计附录 A.5 的 XlsxShapeInfo）：给 xlsx-drawing-objects.mjs 用。
 * - childElements：按层取顶层子元素（组合可以嵌套，不能用非贪婪正则一把抓）。
 * - colorOf：srgbClr / sysClr / schemeClr（查主题）→ "#RRGGBB"；lumMod 等修饰先不算，认不出返回 null。
 * - shapeInfo：预设几何、纯色填充、边框、文字；spPr 没写时照 xdr:style 的 fillRef / lnRef / fontRef 取主题色。
 */

import { attr, decodeXml } from "./xlsx-xml.mjs";

const EMU_PER_PX = 9525;
/** a:rPr 的 sz 是 1/100 磅。 */
const SIZE_UNITS_PER_PT = 100;
const HEX6 = /^[0-9a-fA-F]{6}$/;
const COLOR_RE = /<(?:\w+:)?(srgbClr|schemeClr|sysClr|prstClr)\b[^>]*>/;
const THEME_SLOTS = ["dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"];
/** schemeClr 的别名（文字 / 背景）→ 主题槽。 */
const THEME_ALIASES = Object.freeze({ tx1: "dk1", bg1: "lt1", tx2: "dk2", bg2: "lt2" });
const SHAPE_ALIGN = new Set(["l", "ctr", "r"]);
const DEFAULT_ALIGN = "l";
const NO_DASH = "solid";
const CUSTOM_GEOMETRY = "custGeom";
const RECT_PRESET = "rect";
const LINE_BREAK = "\n";

const localName = (qname) => qname.slice(qname.indexOf(":") + 1);
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 元素的结束位置（不含）；残缺时返回 xml.length。 */
function elementEnd(xml, qname, from) {
  const re = new RegExp(`<(/?)${escapeRe(qname)}(?=[\\s/>])[^>]*?(/?)>`, "g");
  re.lastIndex = from;
  let depth = 1;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    if (m[1] === "/") depth -= 1;
    else if (m[2] !== "/") depth += 1;
    if (depth === 0) return { closeStart: m.index, end: re.lastIndex };
  }
  return { closeStart: xml.length, end: xml.length };
}

/** 顶层子元素：[{ qname, name（去前缀）, tag（开始标签）, xml（整段）, inner }]。 */
export function childElements(xml) {
  const text = String(xml ?? "");
  const out = [];
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf("<", i);
    if (lt < 0) break;
    const gt = text.indexOf(">", lt);
    if (gt < 0) break;
    const qname = /^<([\w.:-]+)/.exec(text.slice(lt, gt + 1))?.[1];
    if (!qname || text[lt + 1] === "/") {
      i = gt + 1;
      continue;
    }
    const tag = text.slice(lt, gt + 1);
    if (text[gt - 1] === "/") {
      out.push({ qname, name: localName(qname), tag, xml: tag, inner: "" });
      i = gt + 1;
      continue;
    }
    const { closeStart, end } = elementEnd(text, qname, gt + 1);
    out.push({ qname, name: localName(qname), tag, xml: text.slice(lt, end), inner: text.slice(gt + 1, closeStart) });
    i = end;
  }
  return out;
}

export function firstChild(xml, name) {
  return childElements(xml).find((el) => el.name === name) ?? null;
}

/** 主题色表：Map<槽名, "#RRGGBB">（含 tx1 / bg1 等别名）。主题缺失时返回空表。 */
export function readThemeColors(themeXml) {
  const colors = new Map();
  const scheme = String(themeXml ?? "").match(/<(?:\w+:)?clrScheme\b[\s\S]*?<\/(?:\w+:)?clrScheme>/)?.[0] ?? "";
  for (const slot of THEME_SLOTS) {
    const block = scheme.match(new RegExp(`<(?:\\w+:)?${slot}>([\\s\\S]*?)</(?:\\w+:)?${slot}>`))?.[1];
    const color = block ? colorOf(block, null) : null;
    if (color) colors.set(slot, color);
  }
  for (const [alias, slot] of Object.entries(THEME_ALIASES)) if (colors.has(slot)) colors.set(alias, colors.get(slot));
  return colors;
}

/** xml 里第一个颜色元素 → "#RRGGBB"；没有或认不出返回 null。 */
export function colorOf(xml, theme) {
  const m = COLOR_RE.exec(String(xml ?? ""));
  if (!m) return null;
  const hex = m[1] === "sysClr" ? attr(m[0], "lastClr") : attr(m[0], "val");
  if (m[1] === "srgbClr" || m[1] === "sysClr") return HEX6.test(hex) ? `#${hex.toUpperCase()}` : null;
  if (m[1] === "schemeClr") return theme?.get(attr(m[0], "val")) ?? null;
  return null;
}

/** 填充：solidFill 给颜色，noFill / 渐变 / 图片填充给 null；undefined 表示 spPr 没写，交给样式。 */
function fillOf(spPrInner, theme) {
  for (const el of childElements(spPrInner)) {
    if (el.name === "solidFill") return colorOf(el.inner, theme);
    if (el.name === "noFill" || el.name === "gradFill" || el.name === "blipFill" || el.name === "pattFill") return null;
  }
  return undefined;
}

function styleRefColor(styleInner, refName, theme) {
  const ref = styleInner ? firstChild(styleInner, refName) : null;
  if (!ref || Number(attr(ref.tag, "idx")) === 0) return null;
  return colorOf(ref.inner, theme);
}

function lineOf(spPrInner, styleInner, theme) {
  const ln = firstChild(spPrInner, "ln");
  if (!ln) {
    const color = styleRefColor(styleInner, "lnRef", theme);
    return color ? { color, widthPx: 1, dash: null } : null;
  }
  const parts = childElements(ln.inner);
  if (parts.some((el) => el.name === "noFill")) return null;
  const solid = parts.find((el) => el.name === "solidFill");
  const color = solid ? colorOf(solid.inner, theme) : styleRefColor(styleInner, "lnRef", theme);
  const width = Number(attr(ln.tag, "w"));
  const dashVal = attr(parts.find((el) => el.name === "prstDash")?.tag ?? "", "val");
  return {
    color,
    widthPx: width > 0 ? width / EMU_PER_PX : 1,
    dash: dashVal && dashVal !== NO_DASH ? dashVal : null,
  };
}

function runOf(el, fontColor, theme) {
  const rPr = childElements(el.inner).find((child) => child.name === "rPr");
  const t = childElements(el.inner).find((child) => child.name === "t");
  const size = Number(attr(rPr?.tag ?? "", "sz"));
  const solid = rPr ? firstChild(rPr.inner, "solidFill") : null;
  return {
    text: decodeXml(t?.inner ?? ""),
    bold: ["1", "true"].includes(attr(rPr?.tag ?? "", "b")),
    italic: ["1", "true"].includes(attr(rPr?.tag ?? "", "i")),
    sizePt: size > 0 ? size / SIZE_UNITS_PER_PT : null,
    color: (solid ? colorOf(solid.inner, theme) : null) ?? fontColor,
  };
}

function textOf(nodeInner, fontColor, theme) {
  const body = firstChild(nodeInner, "txBody");
  if (!body) return null;
  const paragraphs = [];
  for (const p of childElements(body.inner).filter((el) => el.name === "p")) {
    const children = childElements(p.inner);
    const algn = attr(children.find((el) => el.name === "pPr")?.tag ?? "", "algn");
    const runs = [];
    for (const el of children) {
      if (el.name === "r" || el.name === "fld") runs.push(runOf(el, fontColor, theme));
      else if (el.name === "br") runs.push({ text: LINE_BREAK, bold: false, italic: false, sizePt: null, color: fontColor });
    }
    paragraphs.push({ align: SHAPE_ALIGN.has(algn) ? algn : DEFAULT_ALIGN, runs });
  }
  return paragraphs.some((p) => p.runs.some((r) => r.text.trim() !== "")) ? { paragraphs } : null;
}

/** sp / cxnSp 节点 → XlsxShapeInfo。 */
export function shapeInfo(node, theme) {
  const parts = childElements(node.inner);
  const spPrInner = parts.find((el) => el.name === "spPr")?.inner ?? "";
  const styleInner = parts.find((el) => el.name === "style")?.inner ?? "";
  const geom = childElements(spPrInner).find((el) => el.name === "prstGeom" || el.name === CUSTOM_GEOMETRY);
  const preset = geom?.name === "prstGeom" ? attr(geom.tag, "prst") || RECT_PRESET : geom ? CUSTOM_GEOMETRY : RECT_PRESET;
  const fill = fillOf(spPrInner, theme);
  return {
    preset,
    fill: fill === undefined ? styleRefColor(styleInner, "fillRef", theme) : fill,
    line: lineOf(spPrInner, styleInner, theme),
    text: textOf(node.inner, styleRefColor(styleInner, "fontRef", theme), theme),
  };
}
