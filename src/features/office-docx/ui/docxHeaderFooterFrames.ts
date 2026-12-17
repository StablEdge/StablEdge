import type { DocxPageGeometry } from "./docxAnchorGeometry";
import type { DocxPlacedFrame } from "./docxHeaderFooterParts";
import { twipsToPx } from "./docxLayout";

/**
 * 页眉 / 页脚里图文框（w:framePr）的位置，页面盒坐标（px，未缩放）。WPS 实测 hf_frame：
 * - 横向：hAnchor=page 相对纸，其余（margin / text / 没写）相对版心；xAlign 优先于 x；
 *   outside 奇数页靠右、偶数页靠左，inside 相反（没开奇偶页不同也生效）。
 * - 纵向：vAnchor=text 时框顶 = 它后面那一段的顶（在最后时 = 流的末尾）+ y，y 可以是负数；
 *   vAnchor=page 相对纸顶；margin 和没写 vAnchor 都相对上下页边距（yAlign=bottom 贴下边距）。
 * - 宽：写了 w 按 w；没写的单段框贴合文字，多段框占满版心宽。
 * 绕排（后面的文字避开框）没做：语料里图文框后面基本是空段。
 */
export interface DocxFrameBox {
  left: number;
  top: number;
  /** 把框从 (left, top) 往左 / 往上挪自身宽高的几成（居中 0.5、靠右 / 靠下 1）。 */
  shiftX: number;
  shiftY: number;
  /** null = 贴合文字。 */
  width: number | null;
  height: number | null;
  minHeight: number | null;
  /** 框里段落断行用的宽度。 */
  lineWidth: number;
}

const HALF = 0.5;

/** 0 = 靠起点，0.5 = 居中，1 = 靠终点；不是对齐方式（按偏移量放）返回 null。 */
function alignShift(align: string | null | undefined, oddPage: boolean): number | null {
  switch (align) {
    case "left":
    case "top":
      return 0;
    case "center":
      return HALF;
    case "right":
    case "bottom":
      return 1;
    case "outside":
      return oddPage ? 1 : 0;
    case "inside":
      return oddPage ? 0 : 1;
    default:
      return null;
  }
}

/** flowTop：纵向相对文字的框，它后面那一块的顶在页面盒里的 y；还没量到时传 null（返回 null，先不画）。 */
export function headerFooterFrameBox(
  placed: DocxPlacedFrame,
  geometry: DocxPageGeometry,
  oddPage: boolean,
  flowTop: number | null,
): DocxFrameBox | null {
  const { frame } = placed;
  const contentLeft = geometry.paddingLeft;
  const contentRight = geometry.pageWidth - geometry.paddingRight;
  const contentWidth = contentRight - contentLeft;

  const pageWide = frame.hAnchor === "page";
  const startX = pageWide ? 0 : contentLeft;
  const endX = pageWide ? geometry.pageWidth : contentRight;
  const shiftX = alignShift(frame.xAlign, oddPage);
  const left =
    shiftX === null ? startX + twipsToPx(frame.xTwips ?? 0) : startX + (endX - startX) * shiftX;

  let top: number;
  let shiftY = 0;
  if (frame.vAnchor === "text") {
    if (flowTop === null) return null;
    top = flowTop + twipsToPx(frame.yTwips ?? 0);
  } else {
    const startY = frame.vAnchor === "page" ? 0 : geometry.paddingTop;
    const endY =
      frame.vAnchor === "page" ? geometry.pageHeight : geometry.pageHeight - geometry.paddingBottom;
    const aligned = alignShift(frame.yAlign, oddPage);
    shiftY = aligned ?? 0;
    top =
      aligned === null ? startY + twipsToPx(frame.yTwips ?? 0) : startY + (endY - startY) * aligned;
  }

  const fixedWidth = frame.widthTwips ? twipsToPx(frame.widthTwips) : null;
  const width = fixedWidth ?? (placed.fullWidth ? contentWidth : null);
  const heightPx = frame.heightTwips ? twipsToPx(frame.heightTwips) : null;
  return {
    left,
    top,
    shiftX: shiftX ?? 0,
    shiftY,
    width,
    height: frame.heightRule === "exact" ? heightPx : null,
    minHeight: frame.heightRule === "atLeast" ? heightPx : null,
    lineWidth: width ?? contentWidth,
  };
}
