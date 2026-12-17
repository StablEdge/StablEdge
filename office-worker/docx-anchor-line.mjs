/**
 * 锚定形状里的直线（docx-anchors.mjs 用）：DrawingML a:prstGeom line / straightConnector1、VML v:line。
 * 只解析几何（外框 + 翻转），线条颜色和粗细仍按形状的 a:ln / strokecolor、strokeweight。
 * 直线从外框左上角画到右下角；flipH / flipV 换成另一条对角线。
 */
import { attr } from "./docx-xml.mjs";

// 画成一条直线的预设几何（ECMA-376 20.1.10.56 ST_ShapeType）；折线、曲线连接符不在此列。
const LINE_PRESETS = new Set(["line", "straightConnector1"]);

function firstTag(xml, name) {
  return String(xml).match(new RegExp(`<${name}(?=[\\s/>])[^>]*>`))?.[0] ?? "";
}

function isOn(value) {
  return value === "1" || value === "true";
}

/** DrawingML 形状属性（wps:spPr 内容）的几何：直线给 { geometry, flipH?, flipV? }，其余为空对象。 */
export function drawingGeometry(spPr) {
  const preset = attr(firstTag(spPr, "a:prstGeom"), "prst");
  if (!LINE_PRESETS.has(preset)) return {};
  const xfrm = firstTag(spPr, "a:xfrm");
  return {
    geometry: "line",
    ...(isOn(attr(xfrm, "flipH")) ? { flipH: true } : {}),
    ...(isOn(attr(xfrm, "flipV")) ? { flipV: true } : {}),
  };
}

/** VML from / to 的一个点（`x,y`，长度可带单位；缺一边按 0）。 */
function vmlPoint(value, lengthEmu) {
  const [x, y] = String(value ?? "").split(",");
  return { x: lengthEmu(x?.trim() || "0") ?? 0, y: lengthEmu(y?.trim() || "0") ?? 0 };
}

/**
 * VML v:line 的外框：from / to 是相对定位参照的两个端点（style 的 left / margin-left 等再叠加上去）。
 * 返回 { leftEmu, topEmu, widthEmu, heightEmu, flipH?, flipV? }；不是 v:line 为 null。
 * VML 规范的 from / to 缺省是 0,0 与 10,10（无单位按 px）。
 */
export function vmlLineBox(head, lengthEmu) {
  if (!/^<v:line\b/.test(String(head))) return null;
  const from = vmlPoint(attr(head, "from") || "0,0", lengthEmu);
  const to = vmlPoint(attr(head, "to") || "10,10", lengthEmu);
  return {
    leftEmu: Math.min(from.x, to.x),
    topEmu: Math.min(from.y, to.y),
    widthEmu: Math.abs(to.x - from.x),
    heightEmu: Math.abs(to.y - from.y),
    ...(to.x < from.x ? { flipH: true } : {}),
    ...(to.y < from.y ? { flipV: true } : {}),
  };
}
