/**
 * 段落里的绘图对象（w:drawing 的 DrawingML、w:pict / w:object 的 VML）→ 版式描述：内嵌 / 锚定、尺寸（EMU）、
 * 锚定位置（relativeFrom + 偏移或对齐）、环绕方式、文本框内容区间。只解析，不做渲染决策。
 * 输入是段落的 AlternateContent 遮蔽视图（docx-nested.mjs nestedViews().alternate），偏移即原段落偏移。
 */
import { attr } from "./docx-xml.mjs";
import { topLevelElements } from "./docx-nested.mjs";
import { drawingEffects, vmlColor, vmlEffects } from "./docx-anchor-effects.mjs";
import { drawingGeometry, vmlLineBox } from "./docx-anchor-line.mjs";

export const EMU_PER_PT = 12700;
const EMU_PER_INCH = 914400;
// DrawingML 文本框缺省内边距（a:bodyPr lIns/tIns/rIns/bIns 的缺省值）：左右 0.1in、上下 0.05in；VML v:textbox 同值。
const DEFAULT_INSETS = { left: 91440, top: 45720, right: 91440, bottom: 45720 };
const WRAP_RE = /<wp:wrap(None|Square|Tight|Through|TopAndBottom)\b/;
const WRAP_NAME = { None: "none", Square: "square", Tight: "tight", Through: "through", TopAndBottom: "topAndBottom" };

function firstTag(xml, name) {
  return String(xml).match(new RegExp(`<${name}(?=[\\s/>])[^>]*>`))?.[0] ?? "";
}

function intAttr(tag, name) {
  const value = Number(attr(tag, name));
  return Number.isFinite(value) && attr(tag, name) !== "" ? value : null;
}

/** wp:positionH / wp:positionV → { relativeFrom, offsetEmu, align }。 */
function drawingPosition(xml, axis) {
  const el = String(xml).match(new RegExp(`<wp:position${axis}\\b[^>]*>([\\s\\S]*?)</wp:position${axis}>`));
  if (!el) return { relativeFrom: axis === "H" ? "column" : "paragraph", offsetEmu: 0, align: null };
  const offset = el[1].match(/<wp:posOffset>\s*(-?\d+)\s*<\/wp:posOffset>/)?.[1];
  const align = el[1].match(/<wp:align>\s*(\w+)\s*<\/wp:align>/)?.[1] ?? null;
  return {
    relativeFrom: attr(el[0], "relativeFrom") || (axis === "H" ? "column" : "paragraph"),
    offsetEmu: offset !== undefined ? Number(offset) : align ? null : 0,
    align,
  };
}

function textBoxRanges(xml, offset) {
  return topLevelElements(xml, ["w:txbxContent"]).map((box) => ({
    start: offset + box.openEnd,
    end: offset + box.end - "</w:txbxContent>".length,
  }));
}

function insetsFrom(tag, names, parse) {
  const out = { ...DEFAULT_INSETS };
  for (const [side, name] of names) {
    const value = parse(attr(tag, name));
    if (value !== null) out[side] = value;
  }
  return out;
}

// DrawingML 配色方案别名（ECMA-376 20.1.10.54 ST_SchemeColorVal）→ 主题 clrScheme 里的槽位名。
const SCHEME_ALIAS = { bg1: "lt1", tx1: "dk1", bg2: "lt2", tx2: "dk2" };
// ST_PresetColorVal 里文本框常见的两个预设色（规范定义值）。
const PRESET = { black: "000000", white: "FFFFFF" };

/** a:srgbClr / a:schemeClr / a:prstClr 的颜色（不含 lumMod 等变换）；识别不了为 null。 */
function drawingColor(xml, theme) {
  const srgb = attr(firstTag(xml, "a:srgbClr"), "val");
  if (srgb) return srgb.toUpperCase();
  const scheme = attr(firstTag(xml, "a:schemeClr"), "val");
  if (scheme) return theme?.get?.(SCHEME_ALIAS[scheme] ?? scheme) ?? null;
  return PRESET[attr(firstTag(xml, "a:prstClr"), "val")] ?? null;
}

/** a:solidFill 的颜色；a:noFill 为 "none"；未给出为 null（按文档未指定处理）。 */
function drawingFill(xml, theme) {
  if (/^<a:noFill\b/.test(xml.trim())) return "none";
  return drawingColor(xml, theme);
}

function drawingLine(spPr, theme) {
  const ln = spPr.match(/<a:ln\b[^>]*?(?:\/>|>([\s\S]*?)<\/a:ln>)/);
  if (!ln) return { lineColor: null, lineWidthEmu: null };
  const body = ln[1] ?? "";
  if (/<a:noFill\b/.test(body)) return { lineColor: "none", lineWidthEmu: null };
  return { lineColor: drawingColor(body, theme), lineWidthEmu: intAttr(ln[0], "w") };
}

/** 直线没写 a:ln 颜色时按形状样式的线条引用（wps:style/a:lnRef）取色。 */
function drawingShapeLine(body, spPr, theme, geometry) {
  const line = drawingLine(spPr, theme);
  if (!geometry.geometry || line.lineColor !== null) return line;
  const lnRef = body.match(/<a:lnRef\b[^>]*>([\s\S]*?)<\/a:lnRef>/)?.[1] ?? "";
  return { ...line, lineColor: lnRef ? drawingColor(lnRef, theme) : null };
}

function drawingObject(xml, start, theme) {
  const anchor = topLevelElements(xml, ["wp:anchor", "wp:inline"])[0];
  if (!anchor) return null;
  const body = xml.slice(anchor.start, anchor.end);
  const head = body.slice(0, anchor.openEnd - anchor.start);
  const extent = firstTag(body, "wp:extent");
  const inline = anchor.name === "wp:inline";
  const boxes = textBoxRanges(xml, start);
  const spPr = body.match(/<wps:spPr\b[^>]*>([\s\S]*?)<\/wps:spPr>/)?.[1] ?? "";
  // 形状填充是 spPr 的直接子元素；a:ln 里的 solidFill 是线条颜色，先去掉。
  const fillXml =
    spPr.replace(/<a:ln\b[^>]*\/>|<a:ln\b[^>]*>[\s\S]*?<\/a:ln>/, "").match(/<a:(?:solidFill|noFill)\b[\s\S]*?(?:<\/a:solidFill>|\/>)/)?.[0] ?? "";
  const bodyPr = firstTag(body, "wps:bodyPr");
  const bodyPrInner = body.match(/<wps:bodyPr\b[^>]*>([\s\S]*?)<\/wps:bodyPr>/)?.[1] ?? "";
  const geometry = boxes.length ? {} : drawingGeometry(spPr);
  return {
    source: "drawingml",
    start,
    end: start + xml.length,
    kind: boxes.length ? "textBox" : /<pic:pic\b/.test(body) ? "image" : "shape",
    wrap: inline ? "inline" : WRAP_NAME[body.match(WRAP_RE)?.[1]] ?? "none",
    behindDoc: attr(head, "behindDoc") === "1",
    widthEmu: intAttr(extent, "cx") ?? 0,
    heightEmu: intAttr(extent, "cy") ?? 0,
    horizontal: inline ? null : drawingPosition(body, "H"),
    vertical: inline ? null : drawingPosition(body, "V"),
    textBoxes: boxes,
    insetsEmu: insetsFrom(bodyPr, [["left", "lIns"], ["top", "tIns"], ["right", "rIns"], ["bottom", "bIns"]], (v) =>
      v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null,
    ),
    fillColor: fillXml ? drawingFill(fillXml, theme) : null,
    ...drawingShapeLine(body, spPr, theme, geometry),
    ...geometry,
    imageRelId: attr(firstTag(body, "a:blip"), "r:embed") || attr(firstTag(body, "a:blip"), "r:link") || null,
    noWrap: attr(bodyPr, "wrap") === "none",
    autoFit: /<a:spAutoFit\b/.test(bodyPrInner),
    ...drawingEffects(body, fillXml),
    distEmu: {
      top: intAttr(head, "distT") ?? 0,
      right: intAttr(head, "distR") ?? 0,
      bottom: intAttr(head, "distB") ?? 0,
      left: intAttr(head, "distL") ?? 0,
    },
  };
}

/** VML 长度（pt / in / cm / mm / px，无单位按 px）→ EMU。 */
export function vmlLengthEmu(value) {
  const m = String(value ?? "").trim().match(/^(-?[\d.]+)\s*(pt|in|cm|mm|px|emu)?$/i);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = (m[2] ?? "px").toLowerCase();
  const perUnit = { pt: EMU_PER_PT, in: EMU_PER_INCH, cm: 360000, mm: 36000, px: 9525, emu: 1 }[unit];
  return Math.round(n * perUnit);
}

function vmlStyle(style) {
  const out = {};
  for (const part of String(style).split(";")) {
    const at = part.indexOf(":");
    if (at > 0) out[part.slice(0, at).trim().toLowerCase()] = part.slice(at + 1).trim();
  }
  return out;
}

// VML 定位参照（mso-position-*-relative）→ DrawingML relativeFrom；缺省 text = 栏 / 段落。
// VML mso-position-*-relative → DrawingML relativeFrom；*-margin-area 是页边距区域（WPS 实测 top-margin-area 与 topMargin 同位）。
const VML_RELATIVE_H = {
  page: "page",
  margin: "margin",
  text: "column",
  char: "character",
  "left-margin-area": "leftMargin",
  "right-margin-area": "rightMargin",
  "inner-margin-area": "insideMargin",
  "outer-margin-area": "outsideMargin",
};
const VML_RELATIVE_V = {
  page: "page",
  margin: "margin",
  text: "paragraph",
  line: "line",
  "top-margin-area": "topMargin",
  "bottom-margin-area": "bottomMargin",
  "inner-margin-area": "insideMargin",
  "outer-margin-area": "outsideMargin",
};

function vmlObject(xml, start) {
  const shape = topLevelElements(xml, ["v:shape", "v:rect", "v:roundrect", "v:oval", "v:group", "v:line"])[0];
  if (!shape) return null;
  const head = xml.slice(shape.start, shape.openEnd);
  const style = vmlStyle(attr(head, "style"));
  const absolute = style.position === "absolute";
  const boxes = textBoxRanges(xml, start);
  const wrapType = attr(firstTag(xml, "w10:wrap"), "type");
  const textbox = firstTag(xml, "v:textbox");
  const insetParts = String(attr(textbox, "inset") || "").split(",");
  const fill = attr(head, "filled") === "f" ? "none" : vmlColor(attr(head, "fillcolor") || "#ffffff");
  const stroke = attr(head, "stroked") === "f" ? "none" : vmlColor(attr(head, "strokecolor") || "#000000");
  // v:line 没有 width / height，外框由 from / to 两个端点定。
  const line = vmlLineBox(head, vmlLengthEmu);
  const position = (axis) => {
    const key = axis === "H" ? "horizontal" : "vertical";
    const table = axis === "H" ? VML_RELATIVE_H : VML_RELATIVE_V;
    const relative = style[`mso-position-${key}-relative`] ?? "text";
    const align = style[`mso-position-${key}`];
    const offset = vmlLengthEmu(style[axis === "H" ? "margin-left" : "margin-top"] ?? style[axis === "H" ? "left" : "top"]);
    const lineOffset = line ? line[axis === "H" ? "leftEmu" : "topEmu"] : 0;
    return {
      relativeFrom: table[relative] ?? relative,
      offsetEmu: align && align !== "absolute" ? null : (offset ?? 0) + lineOffset,
      align: align && align !== "absolute" ? align : null,
    };
  };
  return {
    source: "vml",
    start,
    end: start + xml.length,
    kind: boxes.length ? "textBox" : /<v:imagedata\b/.test(xml) ? "image" : "shape",
    wrap: absolute ? (wrapType ? { topAndBottom: "topAndBottom" }[wrapType] ?? wrapType : "none") : "inline",
    behindDoc: absolute && Number.parseInt(style["z-index"] ?? "0", 10) < 0,
    widthEmu: line ? line.widthEmu : (vmlLengthEmu(style.width) ?? 0),
    heightEmu: line ? line.heightEmu : (vmlLengthEmu(style.height) ?? 0),
    horizontal: absolute ? position("H") : null,
    vertical: absolute ? position("V") : null,
    textBoxes: boxes,
    insetsEmu: {
      left: vmlLengthEmu(insetParts[0]) ?? DEFAULT_INSETS.left,
      top: vmlLengthEmu(insetParts[1]) ?? DEFAULT_INSETS.top,
      right: vmlLengthEmu(insetParts[2]) ?? DEFAULT_INSETS.right,
      bottom: vmlLengthEmu(insetParts[3]) ?? DEFAULT_INSETS.bottom,
    },
    fillColor: line ? "none" : fill,
    lineColor: stroke,
    ...(line ? { geometry: "line", ...(line.flipH ? { flipH: true } : {}), ...(line.flipV ? { flipV: true } : {}) } : {}),
    lineWidthEmu: vmlLengthEmu(attr(head, "strokeweight")) ?? (stroke === "none" ? null : EMU_PER_PT * 0.75),
    imageRelId: attr(firstTag(xml, "v:imagedata"), "r:id") || null,
    noWrap: style["mso-wrap-style"] === "none",
    autoFit: /^(t|true)$/i.test(vmlStyle(attr(textbox, "style"))["mso-fit-shape-to-text"] ?? ""),
    ...vmlEffects(xml, style),
    // mso-wrap-distance-*；缺省 0（Word 对 VML 的缺省值就是 0）。
    distEmu: {
      top: vmlLengthEmu(style["mso-wrap-distance-top"]) ?? 0,
      right: vmlLengthEmu(style["mso-wrap-distance-right"]) ?? 0,
      bottom: vmlLengthEmu(style["mso-wrap-distance-bottom"]) ?? 0,
      left: vmlLengthEmu(style["mso-wrap-distance-left"]) ?? 0,
    },
  };
}

/**
 * 段落（AlternateContent 遮蔽视图）里的全部顶层绘图对象，按文档顺序。
 * 文本框里的对象不在此列（属于文本框自己的段落）。
 */
export function paragraphObjects(alternateXml, theme) {
  const source = String(alternateXml);
  if (!/<w:(?:drawing|pict|object)\b/.test(source)) return [];
  const out = [];
  // w:object（嵌入的 OLE 对象）的显示内容是其中 VML v:shape 的 v:imagedata 预览图，按 VML 图片处理。
  for (const el of topLevelElements(source, ["w:drawing", "w:pict", "w:object"])) {
    const xml = source.slice(el.start, el.end);
    const object = el.name === "w:drawing" ? drawingObject(xml, el.start, theme) : vmlObject(xml, el.start);
    if (object) out.push(object);
  }
  return out;
}
