/**
 * 幻灯片背景 → SVG 图形输入（纯函数）。
 *
 * 把 slide 级背景填充表达成一个覆盖整页的 graphic 输入，复用 svgShapeModel 既有的
 * solid/gradient 渲染管线（DRY）；编辑器层与预览层共用，保证两端一致、且置于最底层。
 */
import type { SvgShapeInput } from "../../../../../features/office-editor/shared/drawingml/svgShapeModel";
import type { DrawingTransform } from "../../../../../features/office-editor/shared/drawingml/types";
import type { PptxSlideBackground } from "../model/pptxModel";

/** 背景无旋转/翻转。 */
const IDENTITY_TRANSFORM: DrawingTransform = { rotationDeg: 0, flipH: false, flipV: false };
/** 背景图形输入的稳定 key（z 序最底，铺满整页）。 */
const BACKGROUND_KEY = "slide-bg";

export function backgroundSvgInput(
  background: PptxSlideBackground | null,
  widthPx: number,
  heightPx: number,
): SvgShapeInput | null {
  if (!background || (!background.color && !background.gradient)) return null;
  return {
    kind: "graphic",
    key: BACKGROUND_KEY,
    box: { leftPx: 0, topPx: 0, widthPx, heightPx },
    fillColor: background.color,
    fillHex: background.color?.hex ?? null,
    gradient: background.gradient,
    line: null,
    effects: null,
    geometry: null,
    transform: IDENTITY_TRANSFORM,
    groupKey: null,
    groupEffects: null,
  };
}
