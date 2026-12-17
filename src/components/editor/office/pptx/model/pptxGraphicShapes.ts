import type {
  ColorRGBA,
  EffectList,
  GradientFill,
  LineStyle,
  PresetGeometry,
  DrawingTransform,
} from "../../../../../features/office-editor/shared/drawingml/types";
import { DRAWINGML_ANGLE_UNITS } from "../../../../../features/office-editor/shared/drawingml/constants";
import { colorFromContainer, type PptxTheme } from "./pptxTheme";
import { resolveStyleFill } from "./pptxThemeFill";
import {
  applyGroupTransform,
  resolveGroupEffect,
  resolveGroupTransform,
} from "./pptxGroupTransform";
import {
  colorStyleFromContainer,
  directChildByTag,
  firstByTag,
  intAttr,
  parseEffectList,
  parseGradientFill,
  parseLineStyle,
  parseShadow,
  resolveEffectRef,
  type PptxShadow,
} from "./pptxOoxmlStyle";
import { parseXml, treeOrderOf, type PptxTreeOrdered } from "./pptxXmlTree";

export interface PptxGraphicShape extends PptxTreeOrdered {
  shapeId: string;
  name: string;
  xEmu: number | null;
  yEmu: number | null;
  cxEmu: number | null;
  cyEmu: number | null;
  fillHex: string | null;
  fillColor: ColorRGBA | null;
  gradient: GradientFill | null;
  lineHex: string | null;
  line: LineStyle | null;
  shadow: PptxShadow | null;
  effects: EffectList | null;
  /** 所属组合（带组阴影）的稳定标识；用于 SVG 层合并轮廓投影。无则 null。 */
  groupKey: string | null;
  /** 组级效果（组阴影）；本体不各自投影，交由合并轮廓渲染。 */
  groupEffects: EffectList | null;
  geometry: PresetGeometry | null;
  transform: DrawingTransform;
}

export function parsePresetGeometry(spPr: Element | null): PresetGeometry | null {
  const geom = spPr ? firstByTag(spPr, "a:prstGeom") : null;
  const preset = geom?.getAttribute("prst");
  if (!geom || !preset) return null;
  const adjustments: Record<string, number> = {};
  const gdNodes = geom.getElementsByTagName("a:gd");
  for (let i = 0; i < gdNodes.length; i += 1) {
    const gd = gdNodes.item(i);
    const name = gd?.getAttribute("name");
    const formula = gd?.getAttribute("fmla") ?? "";
    const value = Number(formula.trim().split(/\s+/).at(-1));
    if (name && Number.isFinite(value)) adjustments[name] = value;
  }
  return { preset, adjustments };
}

export function parseTransform(spPr: Element | null): DrawingTransform {
  const xfrm = spPr ? firstByTag(spPr, "a:xfrm") : null;
  return {
    rotationDeg: (intAttr(xfrm, "rot") ?? 0) / DRAWINGML_ANGLE_UNITS,
    flipH: xfrm?.getAttribute("flipH") === "1",
    flipV: xfrm?.getAttribute("flipV") === "1",
  };
}

/** 解析无 txBody 的普通形状，主要用于背景矩形、色块、阴影卡片。 */
export function parseGraphicShapes(slideXml: string, theme: PptxTheme): PptxGraphicShape[] {
  const doc = parseXml(slideXml);
  const sps = doc.getElementsByTagName("p:sp");
  const out: PptxGraphicShape[] = [];
  for (let i = 0; i < sps.length; i += 1) {
    const sp = sps.item(i);
    if (!sp || firstByTag(sp, "p:txBody")) continue;
    const cNvPr = firstByTag(sp, "p:cNvPr");
    const spPr = firstByTag(sp, "p:spPr");
    const style = firstByTag(sp, "p:style");
    const off = spPr ? firstByTag(spPr, "a:off") : null;
    const ext = spPr ? firstByTag(spPr, "a:ext") : null;
    const line = spPr ? firstByTag(spPr, "a:ln") : null;
    const solidFill = directChildByTag(spPr, "a:solidFill");
    const gradFill = directChildByTag(spPr, "a:gradFill");
    const effectList = spPr ? firstByTag(spPr, "a:effectLst") : null;
    // 无内联 solid/grad/noFill 时回退到 p:style/a:fillRef 主题填充（含渐变）。
    const hasInlineFill = !!solidFill || !!gradFill || !!directChildByTag(spPr, "a:noFill");
    const styleFill = hasInlineFill
      ? { color: null, gradient: null }
      : resolveStyleFill(style, theme);
    const inlineGradient = parseGradientFill(gradFill, theme);
    const box = applyGroupTransform(
      resolveGroupTransform(sp),
      intAttr(off, "x"),
      intAttr(off, "y"),
      intAttr(ext, "cx"),
      intAttr(ext, "cy"),
    );
    // 显式 a:effectLst（含空）覆盖 effectRef；无 effectLst 回落 effectRef。
    // 组阴影不并入本体 effects，单独走 groupEffects，由 SVG 层合并轮廓投一层。
    const ownEffects = effectList
      ? parseEffectList(effectList, theme)
      : resolveEffectRef(style, theme);
    const groupEffect = resolveGroupEffect(sp);
    const groupEffects = groupEffect ? parseEffectList(groupEffect.effectList, theme) : null;
    out.push({
      shapeId: cNvPr?.getAttribute("id") ?? `shape${i}`,
      name: cNvPr?.getAttribute("name") ?? "",
      xEmu: box.x,
      yEmu: box.y,
      cxEmu: box.cx,
      cyEmu: box.cy,
      fillHex: colorFromContainer(solidFill, theme) ?? styleFill.color?.hex ?? null,
      fillColor: colorStyleFromContainer(solidFill, theme) ?? styleFill.color,
      gradient: inlineGradient ?? styleFill.gradient,
      lineHex: colorFromContainer(line ? firstByTag(line, "a:solidFill") : null, theme),
      line: parseLineStyle(line, theme),
      shadow: parseShadow(effectList, theme),
      effects: ownEffects,
      groupKey: groupEffects ? groupEffect!.groupKey : null,
      groupEffects,
      geometry: parsePresetGeometry(spPr),
      transform: parseTransform(spPr),
      order: treeOrderOf(sp),
    });
  }
  return out;
}
