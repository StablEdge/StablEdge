/**
 * PPTX 主题（theme1.xml）解析与颜色 / 字体引用解析（纯函数）。
 *
 * OOXML 大量用主题引用：颜色 `<a:schemeClr val="tx1"/>`、字体 `+mn-lt`/`+mj-lt`。
 * 不解析主题就拿不到真实颜色与字体，渲染会失真。这里解析 clrScheme / fontScheme，
 * 并提供把 run/形状里的颜色节点、字体引用解析成具体 hex / 字体名的工具。
 */
import {
  DRAWINGML_ANGLE_UNITS,
  DRAWINGML_GRADIENT_STOP_UNITS,
} from "../../../../../features/office-editor/shared/drawingml/constants";
import type { EffectList } from "../../../../../features/office-editor/shared/drawingml/types";
import { parseColorMods, type ColorMod } from "./pptxColorTransform";

/** 主题色键（clrScheme 子元素）。 */
const SCHEME_COLOR_KEYS = [
  "dk1",
  "lt1",
  "dk2",
  "lt2",
  "accent1",
  "accent2",
  "accent3",
  "accent4",
  "accent5",
  "accent6",
  "hlink",
  "folHlink",
] as const;

/**
 * 幻灯片默认 clrMap（masterClrMapping）：schemeClr 的语义名 → clrScheme 物理键。
 * tx/bg 互换是 PPT 惯例（文本=深、背景=浅）。
 */
const SCHEME_ALIAS: Record<string, string> = {
  tx1: "dk1",
  bg1: "lt1",
  tx2: "dk2",
  bg2: "lt2",
};

/** fillStyleLst 渐变模板的一个 stop：位置 + phClr 上的修饰。 */
export interface ThemeFillStop {
  pos: number;
  mods: ColorMod[];
}

/**
 * fmtScheme/fillStyleLst（或 bgFillStyleLst）的一项，作为以 phClr 为基色的「模板」。
 * fillRef 引用时把 phClr 换成引用色，再按 mods 派生最终颜色。
 */
export type ThemeFillStyle =
  | { kind: "solid"; mods: ColorMod[] }
  | {
      kind: "gradient";
      gradKind: "linear" | "radial";
      angleDeg: number | null;
      stops: ThemeFillStop[];
    };

/** 解析后的主题。 */
export interface PptxTheme {
  /** 物理键（dk1…folHlink）→ #RRGGBB。 */
  colors: Record<string, string>;
  majorLatin: string | null;
  minorLatin: string | null;
  /** fmtScheme/effectStyleLst 解析出的效果样式（按 effectRef 的 1-based idx 对齐）。 */
  effectStyles?: EffectList[];
  /** fmtScheme/fillStyleLst（fillRef idx 1..999 → fillStyles[idx-1]）。 */
  fillStyles?: ThemeFillStyle[];
  /** fmtScheme/bgFillStyleLst（fillRef idx 1001.. → bgFillStyles[idx-1001]）。 */
  bgFillStyles?: ThemeFillStyle[];
}

const FALLBACK_DARK = "#000000";
const FALLBACK_LIGHT = "#ffffff";

function hex(value: string | null): string | null {
  if (!value) return null;
  const v = value.trim().replace(/^#/, "");
  return /^[0-9a-fA-F]{6}$/.test(v) ? `#${v.toLowerCase()}` : null;
}

/** 从颜色容器（如 a:solidFill / dk1）里取首个颜色子节点解析成 hex。 */
export function colorFromContainer(container: Element | null, theme: PptxTheme): string | null {
  if (!container) return null;
  for (let i = 0; i < container.children.length; i += 1) {
    const node = container.children[i];
    const resolved = colorFromNode(node, theme);
    if (resolved) return resolved;
  }
  return null;
}

/** ECMA-376 预设颜色名 → hex（常用子集；用于 a:prstClr，如阴影 prstClr val="black"）。 */
const PRESET_COLORS: Record<string, string> = {
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  green: "#008000",
  blue: "#0000ff",
  yellow: "#ffff00",
  cyan: "#00ffff",
  magenta: "#ff00ff",
  gray: "#808080",
  grey: "#808080",
  darkGray: "#a9a9a9",
  lightGray: "#d3d3d3",
  orange: "#ffa500",
  purple: "#800080",
};

const COLOR_NODE_TAGS = new Set([
  "srgbClr",
  "sysClr",
  "schemeClr",
  "prstClr",
  "hslClr",
  "scrgbClr",
]);

/** 取容器（solidFill / a:gs / fillRef…）下首个颜色子节点。 */
export function firstColorChild(parent: Element | null): Element | null {
  if (!parent) return null;
  for (let i = 0; i < parent.children.length; i += 1) {
    const child = parent.children[i];
    if (COLOR_NODE_TAGS.has(child.localName)) return child;
  }
  return null;
}

/** 解析单个颜色节点（srgbClr / sysClr / schemeClr / prstClr）。 */
export function colorFromNode(node: Element, theme: PptxTheme): string | null {
  switch (node.localName) {
    case "srgbClr":
      return hex(node.getAttribute("val"));
    case "sysClr":
      return hex(node.getAttribute("lastClr")) ?? FALLBACK_DARK;
    case "prstClr":
      return PRESET_COLORS[node.getAttribute("val") ?? ""] ?? null;
    case "schemeClr": {
      const raw = node.getAttribute("val") ?? "";
      const key = SCHEME_ALIAS[raw] ?? raw;
      return theme.colors[key] ?? null;
    }
    default:
      return null;
  }
}

/** 解析字体引用：`+mj-lt` → 主字体，`+mn-lt` → 次字体，否则原样返回。 */
export function resolveTypeface(typeface: string | null, theme: PptxTheme): string | null {
  if (!typeface) return null;
  if (typeface.startsWith("+mj")) return theme.majorLatin;
  if (typeface.startsWith("+mn")) return theme.minorLatin;
  return typeface;
}

function parseClrScheme(doc: Document): Record<string, string> {
  const colors: Record<string, string> = {};
  const scheme = doc.getElementsByTagName("a:clrScheme").item(0);
  if (!scheme) return colors;
  for (const key of SCHEME_COLOR_KEYS) {
    const entry = scheme.getElementsByTagName(`a:${key}`).item(0);
    const value = colorFromContainer(entry, { colors, majorLatin: null, minorLatin: null });
    if (value) colors[key] = value;
  }
  if (!colors.lt1) colors.lt1 = FALLBACK_LIGHT;
  if (!colors.dk1) colors.dk1 = FALLBACK_DARK;
  return colors;
}

/** 解析 fillStyleLst 的一项（solidFill / gradFill）为 phClr 模板。 */
function parseThemeFill(fill: Element): ThemeFillStyle | null {
  if (fill.localName === "solidFill") {
    const color = firstColorChild(fill);
    return color ? { kind: "solid", mods: parseColorMods(color) } : null;
  }
  if (fill.localName === "gradFill") {
    const gsNodes = fill.getElementsByTagName("a:gs");
    const stops: ThemeFillStop[] = [];
    for (let i = 0; i < gsNodes.length; i += 1) {
      const gs = gsNodes.item(i);
      const color = gs ? firstColorChild(gs) : null;
      const pos = gs ? Number(gs.getAttribute("pos")) : NaN;
      if (color && Number.isFinite(pos)) {
        stops.push({ pos: pos / DRAWINGML_GRADIENT_STOP_UNITS, mods: parseColorMods(color) });
      }
    }
    if (stops.length === 0) return null;
    const lin = fill.getElementsByTagName("a:lin").item(0);
    const angle = lin ? Number(lin.getAttribute("ang")) : NaN;
    return {
      kind: "gradient",
      gradKind: fill.getElementsByTagName("a:path").item(0) ? "radial" : "linear",
      angleDeg: Number.isFinite(angle) ? angle / DRAWINGML_ANGLE_UNITS : null,
      stops,
    };
  }
  return null;
}

/** 解析 fillStyleLst / bgFillStyleLst 的直接子项为模板数组（保持顺序）。 */
function parseFillStyleLst(lst: Element | null): ThemeFillStyle[] {
  if (!lst) return [];
  const out: ThemeFillStyle[] = [];
  for (let i = 0; i < lst.children.length; i += 1) {
    const fill = parseThemeFill(lst.children[i]);
    if (fill) out.push(fill);
  }
  return out;
}

function latinOf(parent: Element | null): string | null {
  const latin = parent?.getElementsByTagName("a:latin").item(0);
  const tf = latin?.getAttribute("typeface");
  return tf && tf.length > 0 ? tf : null;
}

/** 解析 theme1.xml 文本为 PptxTheme；缺失走安全回退。 */
export function parseTheme(xml: string | undefined): PptxTheme {
  const empty: PptxTheme = {
    colors: { dk1: FALLBACK_DARK, lt1: FALLBACK_LIGHT },
    majorLatin: null,
    minorLatin: null,
  };
  if (!xml) return empty;

  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const fmt = doc.getElementsByTagName("a:fmtScheme").item(0);
  return {
    colors: parseClrScheme(doc),
    majorLatin: latinOf(doc.getElementsByTagName("a:majorFont").item(0)),
    minorLatin: latinOf(doc.getElementsByTagName("a:minorFont").item(0)),
    fillStyles: parseFillStyleLst(fmt?.getElementsByTagName("a:fillStyleLst").item(0) ?? null),
    bgFillStyles: parseFillStyleLst(fmt?.getElementsByTagName("a:bgFillStyleLst").item(0) ?? null),
  };
}
