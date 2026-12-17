import type { CSSProperties, ReactNode } from "react";

import type { DocxAnchor } from "../../../generated/commands";
import { anchorIsLine } from "./docxAnchorArtKind";
import { anchorFitsText, EMU_PER_PX, emuToPx } from "./docxAnchorGeometry";
import { colorValue } from "./docxRenderStyles";

/** 填充色（不带 # 的十六进制）加不透明度；不是 6 位十六进制时不管不透明度。 */
function fillValue(hex: string | null, opacity: number | null | undefined): string | undefined {
  if (!hex || opacity === null || opacity === undefined || !/^[0-9a-f]{6}$/i.test(hex)) {
    return colorValue(hex);
  }
  const [r, g, b] = [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${opacity})`;
}

function frameStyle(anchor: DocxAnchor): CSSProperties {
  // 艺术字：填充色是字的颜色（DocxWordArtText 用）；直线：线条由 DocxAnchorLine 画。框本身都不画底色、线条和内边距。
  const art = Boolean(anchor.wordArt) || anchorIsLine(anchor);
  const insets = art ? null : anchor.insetsEmu;
  const line = !art && anchor.lineColor && anchor.lineColor !== "none" ? anchor.lineColor : null;
  const fill = !art && anchor.fillColor && anchor.fillColor !== "none" ? anchor.fillColor : null;
  // DrawingML a:ln 缺省线宽 9525 EMU（0.75pt）。
  const lineWidth = Math.max(emuToPx(anchor.lineWidthEmu ?? EMU_PER_PX), 0.5);
  // 根据文字调整大小、不换行：框缩到文字的宽高（加内边距），文字不折行。
  const fits = anchorFitsText(anchor);
  return {
    position: "absolute",
    boxSizing: "border-box",
    width: fits ? "max-content" : emuToPx(anchor.widthEmu),
    height: fits ? undefined : emuToPx(anchor.heightEmu),
    whiteSpace: fits ? "nowrap" : undefined,
    paddingTop: emuToPx(insets?.top),
    paddingRight: emuToPx(insets?.right),
    paddingBottom: emuToPx(insets?.bottom),
    paddingLeft: emuToPx(insets?.left),
    backgroundColor: fillValue(fill, anchor.fillOpacity),
    border: line ? `${lineWidth}px solid ${colorValue(line)}` : undefined,
    // 衬于文字下方：页面盒有 transform（独立层叠上下文），-1 画在纸面背景之上、正文之下。
    zIndex: anchor.behindDoc ? -1 : undefined,
    overflow: "visible",
    textIndent: 0,
  };
}

/** 锚定对象外框（填充、线条、内边距）；内容由调用方给。不进分页测量、不可编辑。 */
export function DocxAnchorFrame({
  anchor,
  left,
  top,
  shiftX,
  shiftY,
  children,
}: {
  anchor: DocxAnchor;
  left: number;
  top: number;
  /** 按自身宽 / 高往左 / 上退的比例（尺寸随文字的文本框居中 / 靠右时用）。 */
  shiftX?: number;
  shiftY?: number;
  children?: ReactNode;
}) {
  // 旋转绕框中心（transform-origin 缺省就是中心）；定位按没转的框算（VML / DrawingML 同口径）。
  const transforms = [
    shiftX || shiftY ? `translate(${-(shiftX ?? 0) * 100}%, ${-(shiftY ?? 0) * 100}%)` : "",
    anchor.rotationDeg ? `rotate(${anchor.rotationDeg}deg)` : "",
  ].filter(Boolean);
  const shift = transforms.length ? transforms.join(" ") : undefined;
  return (
    <div
      data-docx-anchor={anchor.id}
      data-docx-anchor-kind={anchor.kind}
      contentEditable={false}
      style={{ ...frameStyle(anchor), left, top, transform: shift }}
    >
      {children}
    </div>
  );
}
