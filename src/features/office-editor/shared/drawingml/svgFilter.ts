import { DRAWINGML_BLUR_TO_STDDEV } from "./constants";
import type { EffectList } from "./types";

export interface SvgFilterDef {
  id: string;
  markup: string;
}

function shadowOffset(distancePx: number, directionDeg: number): { dx: number; dy: number } {
  const rad = (directionDeg * Math.PI) / 180;
  return { dx: Math.cos(rad) * distancePx, dy: Math.sin(rad) * distancePx };
}

/** blurRad(EMU)→SVG stdDeviation：先按 scale 转 px，再按规范取一半。 */
function blurStdDev(blurEmu: number, scale: number): number {
  return Math.max(0, blurEmu * scale * DRAWINGML_BLUR_TO_STDDEV);
}

function opacity(alpha: number): string {
  return String(Math.max(0, Math.min(1, alpha)));
}

export function filterUrl(id: string): string {
  return `url(#${id})`;
}

export function svgFilterDef(
  id: string,
  effects: EffectList | null,
  scale: number,
  // shadowOnly：只产出外阴影、不并入本体（SourceGraphic）。
  // 用于「整组合并轮廓投一层阴影」——本体由真实形状盖在上层。
  shadowOnly = false,
): SvgFilterDef | null {
  if (!effects) return null;
  const parts: string[] = [];
  if (effects.outerShadow) {
    const shadow = effects.outerShadow;
    const { dx, dy } = shadowOffset(shadow.distanceEmu * scale, shadow.directionDeg);
    // 不能用 <feDropShadow>：经 dangerouslySetInnerHTML 走 HTML 解析器时，
    // SVG 外来内容的标签名修正表不含 feDropShadow（会被解析成无效的 fedropshadow 而失效）。
    // 改用修正表内的基元手工合成外阴影。
    parts.push(
      `<feGaussianBlur in="SourceAlpha" stdDeviation="${blurStdDev(
        shadow.blurEmu,
        scale,
      )}" result="outerBlur" />`,
      `<feOffset in="outerBlur" dx="${dx}" dy="${dy}" result="outerOffset" />`,
      `<feFlood flood-color="${shadow.color.hex}" flood-opacity="${opacity(
        shadow.color.alpha,
      )}" result="outerColor" />`,
      '<feComposite in="outerColor" in2="outerOffset" operator="in" result="outerShadow" />',
    );
    if (!shadowOnly) {
      parts.push(
        '<feMerge><feMergeNode in="outerShadow" /><feMergeNode in="SourceGraphic" /></feMerge>',
      );
    }
  }
  // 合并轮廓模式只取外阴影；内阴影/发光/柔边需要本体，不在此分支。
  if (shadowOnly) {
    if (parts.length === 0) return null;
    return {
      id,
      markup: `<filter id="${id}" x="-50%" y="-50%" width="200%" height="200%">${parts.join("")}</filter>`,
    };
  }
  if (effects.innerShadow) {
    const shadow = effects.innerShadow;
    const { dx, dy } = shadowOffset(shadow.distanceEmu * scale, shadow.directionDeg);
    parts.push(
      `<feOffset in="SourceAlpha" dx="${dx}" dy="${dy}" result="innerOffset" />`,
      `<feGaussianBlur in="innerOffset" stdDeviation="${blurStdDev(
        shadow.blurEmu,
        scale,
      )}" result="innerBlur" />`,
      '<feComposite in="SourceAlpha" in2="innerBlur" operator="out" result="innerCut" />',
      `<feFlood flood-color="${shadow.color.hex}" flood-opacity="${opacity(
        shadow.color.alpha,
      )}" result="innerColor" />`,
      '<feComposite in="innerColor" in2="innerCut" operator="in" result="innerShadow" />',
      '<feMerge><feMergeNode in="SourceGraphic" /><feMergeNode in="innerShadow" /></feMerge>',
    );
  }
  if (effects.glow) {
    parts.push(
      `<feGaussianBlur stdDeviation="${Math.max(
        0,
        effects.glow.radiusEmu * scale,
      )}" result="glowBlur" />`,
      `<feFlood flood-color="${effects.glow.color.hex}" flood-opacity="${opacity(
        effects.glow.color.alpha,
      )}" result="glowColor" />`,
      '<feComposite in="glowColor" in2="glowBlur" operator="in" result="glow" />',
      '<feMerge><feMergeNode in="glow" /><feMergeNode in="SourceGraphic" /></feMerge>',
    );
  }
  if (effects.softEdge) {
    parts.push(
      `<feGaussianBlur stdDeviation="${Math.max(0, effects.softEdge.radiusEmu * scale)}" />`,
    );
  }
  if (parts.length === 0) return null;
  return {
    id,
    markup: `<filter id="${id}" x="-50%" y="-50%" width="200%" height="200%">${parts.join("")}</filter>`,
  };
}
