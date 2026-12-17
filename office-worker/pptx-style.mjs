/** PPT 段落对齐与字符格式的就地改写（只改 op 给出的字段，null / 缺省表示保持原样）。 */
import { directChildren, escapeAttr, expandSelfClosing } from "./ooxml-scan.mjs";
import { BOOL_ON, DEFAULT_ALIGN, TAG, UNDERLINE_ON } from "./pptx-constants.mjs";
import { firstChild, replaceChild, setStartAttr } from "./pptx-props.mjs";

const BOOL_OFF = "0";
const UNDERLINE_OFF = "none";
const COLOR_HEX_RE = /^#?([0-9a-fA-F]{6})$/;
const ALIGN_VALUES = new Set(["l", "ctr", "r", "just", "dist", "justLow", "thaiDist"]);
const FILL_TAGS = ["a:noFill", "a:solidFill", "a:gradFill", "a:blipFill", "a:pattFill", "a:grpFill"];

function splice(xml, start, end, insert) {
  return `${xml.slice(0, start)}${insert}${xml.slice(end)}`;
}

function startTagEnd(xml) {
  return xml.indexOf(">") + 1;
}

function checkAlign(align) {
  const value = align ?? DEFAULT_ALIGN;
  if (!ALIGN_VALUES.has(value)) throw new Error(`invalid align: ${align}`);
  return value;
}

export function setParagraphAlign(paragraphXml, align) {
  const value = checkAlign(align);
  const xml = expandSelfClosing(paragraphXml, TAG.PARAGRAPH);
  const pPr = firstChild(xml, TAG.PARAGRAPH_PROPS);
  if (pPr) return splice(xml, pPr.start, pPr.end, setStartAttr(pPr.xml, "algn", value));
  // a:pPr 必须是 a:p 的第一个子元素。
  const at = startTagEnd(xml);
  return splice(xml, at, at, `<a:pPr algn="${value}"/>`);
}

function underlineValue(props, on) {
  if (!on) return UNDERLINE_OFF;
  const current = props.match(/^<[^>]*\su="([^"]*)"/)?.[1];
  return current && current !== UNDERLINE_OFF ? current : UNDERLINE_ON;
}

/** 改写 a:rPr / a:endParaRPr 元素。 */
export function applyCharStyle(propsXml, op) {
  let props = propsXml;
  if (typeof op.bold === "boolean") props = setStartAttr(props, "b", op.bold ? BOOL_ON : BOOL_OFF);
  if (typeof op.italic === "boolean") props = setStartAttr(props, "i", op.italic ? BOOL_ON : BOOL_OFF);
  if (typeof op.underline === "boolean") props = setStartAttr(props, "u", underlineValue(props, op.underline));
  if (op.font_size_hpt !== null && op.font_size_hpt !== undefined) {
    const size = Number(op.font_size_hpt);
    if (!Number.isInteger(size) || size <= 0) throw new Error(`invalid font_size_hpt: ${op.font_size_hpt}`);
    props = setStartAttr(props, "sz", String(size));
  }
  if (op.color_hex) {
    const hex = String(op.color_hex).match(COLOR_HEX_RE)?.[1];
    if (!hex) throw new Error(`invalid color_hex: ${op.color_hex}`);
    const fill = `<a:solidFill><a:srgbClr val="${hex.toUpperCase()}"/></a:solidFill>`;
    props = replaceChild(props, FILL_TAGS, TAG.SOLID_FILL, fill);
  }
  if (op.font_family) {
    props = replaceChild(props, [TAG.LATIN], TAG.LATIN, `<a:latin typeface="${escapeAttr(op.font_family)}"/>`);
  }
  return props;
}

/** run（a:r / a:br）上改字符格式：没有 a:rPr 时插到第一个子元素位置。 */
export function styleRunElement(runXml, op) {
  const name = runXml.startsWith(`<${TAG.BREAK}`) ? TAG.BREAK : TAG.RUN;
  const xml = expandSelfClosing(runXml, name);
  const rPr = firstChild(xml, TAG.RUN_PROPS);
  if (rPr) return splice(xml, rPr.start, rPr.end, applyCharStyle(rPr.xml, op));
  const at = startTagEnd(xml);
  return splice(xml, at, at, applyCharStyle("<a:rPr/>", op));
}

/** 无 run 的空段：字符格式落在段落结束标记 a:endParaRPr 上（它必须是最后一个子元素）。 */
export function styleEndParagraph(paragraphXml, op) {
  const xml = expandSelfClosing(paragraphXml, TAG.PARAGRAPH);
  const end = firstChild(xml, TAG.END_PARA_PROPS);
  if (end) return splice(xml, end.start, end.end, applyCharStyle(end.xml, op));
  const at = xml.lastIndexOf("</a:p>");
  return splice(xml, at, at, applyCharStyle("<a:endParaRPr/>", op));
}

/** 段内所有 run 与段落结束标记统一改字符格式（set_shape_style 用）。 */
export function styleWholeParagraph(paragraphXml, op) {
  let xml = styleEndParagraph(paragraphXml, op);
  const runs = directChildren(xml).filter((c) => c.name === TAG.RUN || c.name === TAG.BREAK);
  for (const run of runs.reverse()) xml = splice(xml, run.start, run.end, styleRunElement(run.xml, op));
  return xml;
}
