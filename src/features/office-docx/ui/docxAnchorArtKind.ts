import type { DocxAnchor, DocxImageAdjust } from "../../../generated/commands";

/** 锚定对象里艺术字 / 冲蚀图片的纯函数（组件在 DocxAnchorArt.tsx）。 */

/**
 * 亮度 / 对比度 → 每个颜色通道的线性映射 v' = slope·v + intercept（0~1，超出截断）。
 * 斜率 = 1 + 对比度；截距按 WPS 导出的冲蚀图片实测拟合（亮度 +0.7、对比度 −0.7 时 v' = 0.3v + 0.804，
 * 与 VML 写法 gain·(v + blacklevel) + (1 − gain) 一致）。
 */
export function imageAdjustTransfer(adjust: DocxImageAdjust): { slope: number; intercept: number } {
  const slope = 1 + adjust.contrast;
  return { slope, intercept: slope * (adjust.brightness / 2) + (1 - slope) };
}

/** 锚定对象是不是只画艺术字 / 图片 / 直线（不画文字块）。 */
export function anchorHasArtwork(anchor: DocxAnchor): boolean {
  return Boolean(anchor.wordArt || anchor.relationshipId || anchorIsLine(anchor));
}

/** 直线形状（DrawingML prstGeom line / 直线连接符、VML v:line）：外框只定位，不画底色、边框和内边距。 */
export function anchorIsLine(anchor: DocxAnchor): boolean {
  return anchor.geometry === "line";
}

/**
 * 直线在外框里的两个端点（px）：缺省左上 → 右下；flipH / flipV 各自把横 / 纵坐标对调。
 * 外框宽或高为 0 时就是水平 / 竖直线。
 */
export function anchorLineEnds(
  width: number,
  height: number,
  flipH: boolean,
  flipV: boolean,
): { x1: number; y1: number; x2: number; y2: number } {
  return {
    x1: flipH ? width : 0,
    y1: flipV ? height : 0,
    x2: flipH ? 0 : width,
    y2: flipV ? 0 : height,
  };
}
