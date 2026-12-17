/**
 * 形状样式填充解析：p:style/a:fillRef → 主题 fillStyleLst 模板 → 具体颜色/渐变。
 *
 * 自选图形（autoshape）的可见填充常不写在 spPr 内联里，而是通过 `<a:fillRef idx=..>`
 * 引用主题 fmtScheme 的 fillStyleLst（含渐变模板），并以 fillRef 的颜色替换模板中的
 * phClr 占位色。此模块负责把这层引用解析成可直接渲染的 solid / gradient。
 */
import type {
  ColorRGBA,
  GradientFill,
} from "../../../../../features/office-editor/shared/drawingml/types";
import { applyColorMods, parseColorMods, type ColorMod } from "./pptxColorTransform";
import { colorFromNode, firstColorChild, type PptxTheme, type ThemeFillStyle } from "./pptxTheme";
import { firstByTag } from "./pptxOoxmlStyle";

export interface StyleFill {
  color: ColorRGBA | null;
  gradient: GradientFill | null;
}

const EMPTY_STYLE_FILL: StyleFill = { color: null, gradient: null };
/** fillRef idx >= 此值引用 bgFillStyleLst（否则引用 fillStyleLst）。 */
const BG_FILL_REF_BASE = 1001;

/** 在 phClr（已解析为 ColorRGBA）上叠加模板修饰，alpha 相乘。 */
function derive(ph: ColorRGBA, mods: ColorMod[]): ColorRGBA {
  const c = applyColorMods(ph.hex, mods);
  return { hex: c.hex, alpha: Math.max(0, Math.min(1, ph.alpha * c.alpha)) };
}

function pickTemplate(idx: number, theme: PptxTheme): ThemeFillStyle | undefined {
  if (idx >= BG_FILL_REF_BASE) return theme.bgFillStyles?.[idx - BG_FILL_REF_BASE];
  return theme.fillStyles?.[idx - 1];
}

/**
 * 解析 p:style 的 a:fillRef 为最终填充。
 * idx<=0 或无 fillRef/颜色 → 空（交由调用方按"无填充"处理）。
 */
export function resolveStyleFill(style: Element | null, theme: PptxTheme): StyleFill {
  if (!style) return EMPTY_STYLE_FILL;
  const fillRef = firstByTag(style, "a:fillRef");
  if (!fillRef) return EMPTY_STYLE_FILL;
  const idx = Number(fillRef.getAttribute("idx") ?? "0");
  if (!Number.isFinite(idx) || idx <= 0) return EMPTY_STYLE_FILL;

  const colorNode = firstColorChild(fillRef);
  const baseHex = colorNode ? colorFromNode(colorNode, theme) : null;
  if (!baseHex) return EMPTY_STYLE_FILL;
  const ph = applyColorMods(baseHex, colorNode ? parseColorMods(colorNode) : []);

  const template = pickTemplate(idx, theme);
  if (!template) return { color: ph, gradient: null };
  if (template.kind === "solid") return { color: derive(ph, template.mods), gradient: null };

  const stops = template.stops.map((stop) => ({
    position: stop.pos,
    color: derive(ph, stop.mods),
  }));
  return {
    color: null,
    gradient: { kind: template.gradKind, angleDeg: template.angleDeg, stops },
  };
}
