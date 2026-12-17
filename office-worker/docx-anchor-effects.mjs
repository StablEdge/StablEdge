/**
 * 锚定对象的外观补充（docx-anchors.mjs 用）：旋转、填充不透明度、VML 艺术字（文字水印）、图片亮度 / 对比度
 * （冲蚀图片水印）、VML 颜色名。只解析，不做渲染决策；没写的不输出。
 */
import { attr, unescapeXml } from "./docx-xml.mjs";

// VML 颜色名（VML 规范沿用的 HTML 4 十六色），其余名字认不出。
const VML_COLOR_NAMES = Object.freeze({
  black: "000000",
  silver: "C0C0C0",
  gray: "808080",
  white: "FFFFFF",
  maroon: "800000",
  red: "FF0000",
  purple: "800080",
  fuchsia: "FF00FF",
  green: "008000",
  lime: "00FF00",
  olive: "808000",
  yellow: "FFFF00",
  navy: "000080",
  blue: "0000FF",
  teal: "008080",
  aqua: "00FFFF",
});

/** VML 颜色值（`#rgb` / `#rrggbb` / 颜色名，后面可跟 ` [索引]`）→ 不带 # 的十六进制；认不出原样去掉 #。 */
export function vmlColor(value) {
  const token = String(value ?? "").trim().split(/\s+/)[0] ?? "";
  const named = VML_COLOR_NAMES[token.toLowerCase()];
  if (named) return named;
  const hex = token.replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(hex)) return [...hex].map((c) => c + c).join("");
  return hex;
}

/** VML 小数（`0.5` / `.5` / `32768f` 即 1/65536 为单位 / `50%`）；没写或认不出为 null。 */
function vmlFraction(value) {
  const text = String(value ?? "").trim();
  const m = text.match(/^(-?[\d.]+)\s*(f|%)?$/i);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  if (m[2]?.toLowerCase() === "f") return n / 65536;
  return m[2] === "%" ? n / 100 : n;
}

function clampUnit(value) {
  return Math.max(-1, Math.min(1, Math.round(value * 1000) / 1000));
}

function firstTag(xml, name) {
  return String(xml).match(new RegExp(`<${name}(?=[\\s/>])[^>]*>`))?.[0] ?? "";
}

/** VML style 的 rotation（度；可带 fd 后缀，1/65536 度）；0 或没写为 null。 */
function vmlRotation(style) {
  const text = String(style.rotation ?? "").trim();
  const m = text.match(/^(-?[\d.]+)\s*(fd)?$/i);
  if (!m) return null;
  const deg = (Number(m[1]) / (m[2] ? 65536 : 1)) % 360;
  return deg ? (deg + 360) % 360 : null;
}

/** VML v:textpath → 艺术字；string 写在形状自己的 textpath 上，fitshape 常写在 v:shapetype 的 textpath 上。 */
function vmlWordArt(xml) {
  const textpath = String(xml).match(/<v:textpath\b[^>]*\bstring="[^"]*"[^>]*>/)?.[0];
  if (!textpath) return null;
  const text = unescapeXml(attr(textpath, "string"));
  if (!text) return null;
  const style = {};
  for (const part of unescapeXml(attr(textpath, "style")).split(";")) {
    const at = part.indexOf(":");
    if (at > 0) style[part.slice(0, at).trim().toLowerCase()] = part.slice(at + 1).trim();
  }
  const family = (style["font-family"] ?? "").replace(/^["']|["']$/g, "").trim();
  const fit = /<v:textpath\b[^>]*\bfitshape="(?:t|true)"/i.test(xml);
  // 按墨迹铺满框高：trim="t"，或 style 里开了 v-text-kern（WPS 实测 tdf114308 的变体：两项任一就拉满）。
  const trim = /^(?:t|true)$/i.test(attr(textpath, "trim")) || /^(?:t|true)$/i.test(style["v-text-kern"] ?? "");
  return {
    text,
    ...(family ? { fontFamily: family } : {}),
    ...(/^(bold|[6-9]00)$/i.test(style["font-weight"] ?? "") ? { bold: true } : {}),
    ...(/^italic$/i.test(style["font-style"] ?? "") ? { italic: true } : {}),
    ...(fit ? { fitShape: true } : {}),
    ...(trim ? { trim: true } : {}),
  };
}

/**
 * VML v:imagedata 的 gain / blacklevel → 亮度 / 对比度（与 DrawingML a:lum 同一含义）：
 * 对比度 = gain − 1，亮度 = blacklevel × 2（Word 的「冲蚀」写成 gain 0.3、blacklevel 0.35 = 亮度 +0.7、对比度 −0.7）。
 */
function vmlImageAdjust(xml) {
  const data = firstTag(xml, "v:imagedata");
  if (!data) return null;
  const gain = vmlFraction(attr(data, "gain"));
  const black = vmlFraction(attr(data, "blacklevel"));
  if (gain === null && black === null) return null;
  return { brightness: clampUnit((black ?? 0) * 2), contrast: clampUnit((gain ?? 1) - 1) };
}

/** VML 形状的外观补充。xml 是形状元素，style 是解析过的 style。 */
export function vmlEffects(xml, style) {
  const rotation = vmlRotation(style);
  const opacity = vmlFraction(attr(firstTag(xml, "v:fill"), "opacity"));
  const wordArt = vmlWordArt(xml);
  const imageAdjust = vmlImageAdjust(xml);
  return {
    ...(rotation !== null ? { rotationDeg: rotation } : {}),
    ...(opacity !== null && opacity < 1 ? { fillOpacity: Math.max(0, opacity) } : {}),
    ...(wordArt ? { wordArt } : {}),
    ...(imageAdjust ? { imageAdjust } : {}),
  };
}

/** DrawingML：a:xfrm/@rot（1/60000 度）、填充里的 a:alpha、a:blip 里的 a:lum 或 a14:brightnessContrast（1/100000）。 */
export function drawingEffects(body, fillXml) {
  const rot = Number(attr(firstTag(body, "a:xfrm"), "rot"));
  const deg = Number.isFinite(rot) && rot ? ((rot / 60000) % 360 + 360) % 360 : 0;
  const alpha = Number(attr(firstTag(fillXml, "a:alpha"), "val"));
  const blip = String(body).match(/<a:blip\b[^>]*>([\s\S]*?)<\/a:blip>/)?.[1] ?? "";
  const lum = firstTag(blip, "a:lum") || firstTag(blip, "a14:brightnessContrast");
  const bright = Number(attr(lum, "bright") || 0);
  const contrast = Number(attr(lum, "contrast") || 0);
  const adjust = lum && (bright || contrast);
  return {
    ...(deg ? { rotationDeg: deg } : {}),
    ...(firstTag(fillXml, "a:alpha") && Number.isFinite(alpha) && alpha < 100000 ? { fillOpacity: alpha / 100000 } : {}),
    ...(adjust ? { imageAdjust: { brightness: clampUnit(bright / 100000), contrast: clampUnit(contrast / 100000) } } : {}),
  };
}
