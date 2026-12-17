import {
  DRAWINGML_ANGLE_UNITS,
  DRAWINGML_DEFAULT_LINE_WIDTH_EMU,
  DRAWINGML_GRADIENT_STOP_UNITS,
  DRAWINGML_PERCENT_UNITS,
} from "../../../../../features/office-editor/shared/drawingml/constants";
import type {
  ColorRGBA,
  DrawingShadow,
  EffectList,
  GlowEffect,
  GradientFill,
  LineStyle,
  SoftEdgeEffect,
} from "../../../../../features/office-editor/shared/drawingml/types";
import { DEFAULT_TEXT_HEX, PPTX_ALIGN, type PptxAlign } from "../constants";
import { colorFromContainer, colorFromNode, resolveTypeface, type PptxTheme } from "./pptxTheme";

const PERCENT_UNITS = 1000;

export interface PptxShadow {
  colorHex: string;
  alpha: number;
  blurEmu: number;
  distanceEmu: number;
  directionDeg: number;
}

export interface PptxTextInsets {
  leftEmu: number;
  rightEmu: number;
  topEmu: number;
  bottomEmu: number;
}

export function colorToCss(color: ColorRGBA | null): string | undefined {
  if (!color) return undefined;
  if (color.alpha >= 1) return color.hex;
  const hex = color.hex.replace("#", "");
  const r = Number.parseInt(hex.slice(0, 2), 16);
  const g = Number.parseInt(hex.slice(2, 4), 16);
  const b = Number.parseInt(hex.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${color.alpha})`;
}

export interface PptxRunDefaults {
  fontFamily: string | null;
  fontSizeHpt: number | null;
  bold: boolean | null;
  italic: boolean | null;
  underline: boolean | null;
  colorHex: string | null;
  shadow: PptxShadow | null;
}

export interface PptxParagraphMetrics {
  marginLeftEmu: number | null;
  indentEmu: number | null;
  spaceBeforePct: number | null;
  spaceBeforePt: number | null;
  spaceAfterPct: number | null;
  spaceAfterPt: number | null;
  lineSpacingPct: number | null;
  lineSpacingPt: number | null;
}

export const EMPTY_PARAGRAPH_METRICS: PptxParagraphMetrics = {
  marginLeftEmu: null,
  indentEmu: null,
  spaceBeforePct: null,
  spaceBeforePt: null,
  spaceAfterPct: null,
  spaceAfterPt: null,
  lineSpacingPct: null,
  lineSpacingPt: null,
};

export const DEFAULT_TEXT_INSETS: PptxTextInsets = {
  leftEmu: 91440,
  rightEmu: 91440,
  topEmu: 45720,
  bottomEmu: 45720,
};

export function intAttr(el: Element | null, attr: string): number | null {
  const raw = el?.getAttribute(attr);
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

export function firstByTag(parent: Element, tag: string): Element | null {
  return parent.getElementsByTagName(tag).item(0);
}

/** 仅查找直接子节点，避免把 a:ln 内的边框填充误当成形状自身填充。 */
export function directChildByTag(parent: Element | null, tag: string): Element | null {
  if (!parent) return null;
  const local = tag.includes(":") ? tag.slice(tag.indexOf(":") + 1) : tag;
  for (let i = 0; i < parent.children.length; i += 1) {
    const child = parent.children[i];
    if (child.tagName === tag || child.localName === local) return child;
  }
  return null;
}

function normalizeAlpha(raw: number | null): number {
  if (raw === null) return 1;
  return Math.max(0, Math.min(1, raw / DRAWINGML_PERCENT_UNITS));
}

function alphaFromColorNode(node: Element): number {
  const alpha = intAttr(firstByTag(node, "a:alpha"), "val");
  return normalizeAlpha(alpha);
}

export function colorStyleFromContainer(
  container: Element | null,
  theme: PptxTheme,
): ColorRGBA | null {
  if (!container) return null;
  for (let i = 0; i < container.children.length; i += 1) {
    const node = container.children[i];
    const hex = colorFromNode(node, theme);
    if (hex) return { hex, alpha: alphaFromColorNode(node) };
  }
  return null;
}

function parseDrawingShadow(
  shadow: Element | null,
  kind: DrawingShadow["kind"],
  theme: PptxTheme,
): DrawingShadow | null {
  if (!shadow) return null;
  const color = colorStyleFromContainer(shadow, theme) ?? { hex: DEFAULT_TEXT_HEX, alpha: 1 };
  return {
    kind,
    color,
    blurEmu: intAttr(shadow, "blurRad") ?? 0,
    distanceEmu: intAttr(shadow, "dist") ?? 0,
    directionDeg: (intAttr(shadow, "dir") ?? 0) / DRAWINGML_ANGLE_UNITS,
  };
}

function parseGlow(parent: Element | null, theme: PptxTheme): GlowEffect | null {
  const glow = parent ? firstByTag(parent, "a:glow") : null;
  if (!glow) return null;
  return {
    color: colorStyleFromContainer(glow, theme) ?? { hex: DEFAULT_TEXT_HEX, alpha: 1 },
    radiusEmu: intAttr(glow, "rad") ?? 0,
  };
}

function parseSoftEdge(parent: Element | null): SoftEdgeEffect | null {
  const softEdge = parent ? firstByTag(parent, "a:softEdge") : null;
  if (!softEdge) return null;
  return { radiusEmu: intAttr(softEdge, "rad") ?? 0 };
}

export function parseEffectList(parent: Element | null, theme: PptxTheme): EffectList | null {
  if (!parent) return null;
  const out: EffectList = {
    outerShadow: parseDrawingShadow(firstByTag(parent, "a:outerShdw"), "outer", theme),
    innerShadow: parseDrawingShadow(firstByTag(parent, "a:innerShdw"), "inner", theme),
    glow: parseGlow(parent, theme),
    softEdge: parseSoftEdge(parent),
  };
  return out.outerShadow || out.innerShadow || out.glow || out.softEdge ? out : null;
}

const EMPTY_EFFECTS: EffectList = {
  outerShadow: null,
  innerShadow: null,
  glow: null,
  softEdge: null,
};

/** 解析主题 effectStyleLst；effectRef@idx 是 1-based，所以空效果也要占位。 */
export function parseThemeEffectStyles(themeXml: string, theme: PptxTheme): EffectList[] {
  const doc = new DOMParser().parseFromString(themeXml, "application/xml");
  const list = doc.getElementsByTagName("a:effectStyleLst").item(0);
  if (!list) return [];
  const styles: EffectList[] = [];
  const nodes = list.getElementsByTagName("a:effectStyle");
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes.item(i);
    const effectList = node ? firstByTag(node, "a:effectLst") : null;
    styles.push(parseEffectList(effectList, theme) ?? EMPTY_EFFECTS);
  }
  return styles;
}

/** 无内联 effectLst 时，按 p:style/a:effectRef 引用主题效果样式。 */
export function resolveEffectRef(style: Element | null, theme: PptxTheme): EffectList | null {
  if (!style) return null;
  const ref = firstByTag(style, "a:effectRef");
  const idx = intAttr(ref, "idx");
  if (idx === null || idx < 1) return null;
  const effects = theme.effectStyles?.[idx - 1] ?? null;
  return effects && (effects.outerShadow || effects.innerShadow || effects.glow || effects.softEdge)
    ? effects
    : null;
}

export function parseShadow(parent: Element | null, theme: PptxTheme): PptxShadow | null {
  const outer = parseEffectList(parent, theme)?.outerShadow;
  if (!outer) return null;
  return {
    colorHex: outer.color.hex,
    alpha: outer.color.alpha,
    blurEmu: outer.blurEmu,
    distanceEmu: outer.distanceEmu,
    directionDeg: outer.directionDeg,
  };
}

export function parseLineStyle(line: Element | null, theme: PptxTheme): LineStyle | null {
  if (!line || firstByTag(line, "a:noFill")) return null;
  const dash = firstByTag(line, "a:prstDash")?.getAttribute("val") ?? null;
  return {
    color: colorStyleFromContainer(firstByTag(line, "a:solidFill"), theme),
    widthEmu: intAttr(line, "w") ?? DRAWINGML_DEFAULT_LINE_WIDTH_EMU,
    dash,
    cap: line.getAttribute("cap"),
  };
}

export function parseGradientFill(fill: Element | null, theme: PptxTheme): GradientFill | null {
  if (!fill) return null;
  const stops = Array.from(fill.getElementsByTagName("a:gs"))
    .map((gs) => {
      const color = colorStyleFromContainer(gs, theme);
      const pos = intAttr(gs, "pos");
      return color && pos !== null
        ? { position: pos / DRAWINGML_GRADIENT_STOP_UNITS, color }
        : null;
    })
    .filter((stop): stop is NonNullable<typeof stop> => stop !== null);
  if (stops.length === 0) return null;
  const lin = firstByTag(fill, "a:lin");
  return {
    kind: firstByTag(fill, "a:path") ? "radial" : "linear",
    angleDeg: lin ? (intAttr(lin, "ang") ?? 0) / DRAWINGML_ANGLE_UNITS : null,
    stops,
  };
}

export function parseTextInsets(bodyPr: Element | null): PptxTextInsets {
  return {
    leftEmu: intAttr(bodyPr, "lIns") ?? DEFAULT_TEXT_INSETS.leftEmu,
    rightEmu: intAttr(bodyPr, "rIns") ?? DEFAULT_TEXT_INSETS.rightEmu,
    topEmu: intAttr(bodyPr, "tIns") ?? DEFAULT_TEXT_INSETS.topEmu,
    bottomEmu: intAttr(bodyPr, "bIns") ?? DEFAULT_TEXT_INSETS.bottomEmu,
  };
}

/** 文本换行方式：square=自动换行(默认)，none=不换行。 */
export type PptxTextWrap = "square" | "none";

/** normAutofit 缩放：fontScale 字号比例(0..1)，lineSpaceReduction 行距缩减比例(0..1)。 */
export interface PptxBodyAutofit {
  fontScale: number;
  lineSpaceReduction: number;
}

/** a:bodyPr/@wrap → 换行方式。 */
export function parseBodyWrap(bodyPr: Element | null): PptxTextWrap {
  return bodyPr?.getAttribute("wrap") === "none" ? "none" : "square";
}

/**
 * a:bodyPr/a:normAutofit → 自动缩放参数；无 normAutofit 返回 null。
 * fontScale / lnSpcReduction 单位为 1000 分之一百分比（100000 = 100%）。
 */
export function parseBodyAutofit(bodyPr: Element | null): PptxBodyAutofit | null {
  const na = bodyPr ? firstByTag(bodyPr, "a:normAutofit") : null;
  if (!na) return null;
  const fontScale = intAttr(na, "fontScale");
  const reduction = intAttr(na, "lnSpcReduction");
  return {
    fontScale: fontScale === null ? 1 : fontScale / DRAWINGML_PERCENT_UNITS,
    lineSpaceReduction: reduction === null ? 0 : reduction / DRAWINGML_PERCENT_UNITS,
  };
}

function spacingPct(container: Element | null, tag: "a:spcBef" | "a:spcAft" | "a:lnSpc") {
  // 必须在对应 spc 包裹元素内部取 spcPct；缺失时返回 null。
  // 不可回退到整个 pPr，否则 firstByTag 的后代搜索会把 a:lnSpc 的 spcPct 误当成 spcBef/spcAft。
  const wrap = container ? firstByTag(container, tag) : null;
  const pct = wrap ? firstByTag(wrap, "a:spcPct") : null;
  const val = intAttr(pct, "val");
  return val === null ? null : val / PERCENT_UNITS;
}

function spacingPt(container: Element | null, tag: "a:spcBef" | "a:spcAft" | "a:lnSpc") {
  const wrap = container ? firstByTag(container, tag) : null;
  const pts = wrap ? firstByTag(wrap, "a:spcPts") : null;
  const val = intAttr(pts, "val");
  return val === null ? null : val / 100;
}

export function parseParagraphMetrics(pPr: Element | null): PptxParagraphMetrics {
  return {
    marginLeftEmu: intAttr(pPr, "marL"),
    indentEmu: intAttr(pPr, "indent"),
    spaceBeforePct: spacingPct(pPr, "a:spcBef"),
    spaceBeforePt: spacingPt(pPr, "a:spcBef"),
    spaceAfterPct: spacingPct(pPr, "a:spcAft"),
    spaceAfterPt: spacingPt(pPr, "a:spcAft"),
    lineSpacingPct: spacingPct(pPr, "a:lnSpc"),
    lineSpacingPt: spacingPt(pPr, "a:lnSpc"),
  };
}

export function mergeParagraphMetrics(
  own: PptxParagraphMetrics,
  inherited: PptxParagraphMetrics | null,
): PptxParagraphMetrics {
  return {
    marginLeftEmu: own.marginLeftEmu ?? inherited?.marginLeftEmu ?? null,
    indentEmu: own.indentEmu ?? inherited?.indentEmu ?? null,
    spaceBeforePct: own.spaceBeforePct ?? inherited?.spaceBeforePct ?? null,
    spaceBeforePt: own.spaceBeforePt ?? inherited?.spaceBeforePt ?? null,
    spaceAfterPct: own.spaceAfterPct ?? inherited?.spaceAfterPct ?? null,
    spaceAfterPt: own.spaceAfterPt ?? inherited?.spaceAfterPt ?? null,
    lineSpacingPct: own.lineSpacingPct ?? inherited?.lineSpacingPct ?? null,
    lineSpacingPt: own.lineSpacingPt ?? inherited?.lineSpacingPt ?? null,
  };
}

function boolAttr(el: Element | null, attr: string): boolean | null {
  const raw = el?.getAttribute(attr);
  return raw === null || raw === undefined ? null : raw === "1";
}

export function parseRunDefaults(rPr: Element | null, theme: PptxTheme): PptxRunDefaults {
  const underline = rPr?.getAttribute("u") ?? null;
  return {
    fontFamily: rPr
      ? resolveTypeface(firstByTag(rPr, "a:latin")?.getAttribute("typeface") ?? null, theme)
      : null,
    fontSizeHpt: intAttr(rPr, "sz"),
    bold: boolAttr(rPr, "b"),
    italic: boolAttr(rPr, "i"),
    underline: underline === null ? null : underline !== "none",
    colorHex: rPr ? colorFromContainer(firstByTag(rPr, "a:solidFill"), theme) : null,
    shadow: rPr ? parseShadow(firstByTag(rPr, "a:effectLst"), theme) : null,
  };
}

export function parseShapeStyleDefaults(style: Element | null, theme: PptxTheme): PptxRunDefaults {
  const fontRef = style ? firstByTag(style, "a:fontRef") : null;
  const idx = fontRef?.getAttribute("idx");
  const fontFamily = idx === "major" ? theme.majorLatin : idx === "minor" ? theme.minorLatin : null;
  return {
    fontFamily,
    fontSizeHpt: null,
    bold: null,
    italic: null,
    underline: null,
    colorHex: colorFromContainer(fontRef, theme),
    shadow: null,
  };
}

export function mergeRunDefaults(...styles: (PptxRunDefaults | null | undefined)[]) {
  const out: PptxRunDefaults = {
    fontFamily: null,
    fontSizeHpt: null,
    bold: null,
    italic: null,
    underline: null,
    colorHex: null,
    shadow: null,
  };
  for (const style of styles) {
    if (!style) continue;
    out.fontFamily ??= style.fontFamily;
    out.fontSizeHpt ??= style.fontSizeHpt;
    out.bold ??= style.bold;
    out.italic ??= style.italic;
    out.underline ??= style.underline;
    out.colorHex ??= style.colorHex;
    out.shadow ??= style.shadow;
  }
  return out;
}

export function alignAttr(el: Element | null): PptxAlign | null {
  const raw = el?.getAttribute("algn");
  return raw === PPTX_ALIGN.CENTER ||
    raw === PPTX_ALIGN.RIGHT ||
    raw === PPTX_ALIGN.JUSTIFY ||
    raw === PPTX_ALIGN.LEFT
    ? raw
    : null;
}

export function shadowToCss(shadow: PptxShadow | null, scale: number): string | undefined {
  if (!shadow) return undefined;
  const rad = (shadow.directionDeg * Math.PI) / 180;
  const x = Math.cos(rad) * shadow.distanceEmu * scale;
  const y = Math.sin(rad) * shadow.distanceEmu * scale;
  const blur = Math.max(0, shadow.blurEmu * scale);
  return `${x}px ${y}px ${blur}px ${shadow.colorHex}${Math.round(shadow.alpha * 255)
    .toString(16)
    .padStart(2, "0")}`;
}
