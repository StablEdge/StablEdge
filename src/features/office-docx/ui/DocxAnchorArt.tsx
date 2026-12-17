import { useId, useLayoutEffect, useRef, useState } from "react";

import type { DocxAnchor, DocxImageAdjust, DocxWordArt } from "../../../generated/commands";
import { useDocxFontEpoch } from "../linebreak/fontEpoch";
import { anchorIsLine, anchorLineEnds, imageAdjustTransfer } from "./docxAnchorArtKind";
import { EMU_PER_PX, emuToPx } from "./docxAnchorGeometry";
import { cssFontFamily } from "./docxFontStack";
import { DocxPicture } from "./DocxPicture";
import { colorValue } from "./docxRenderStyles";
import { measureInk, type WordArtInk, wordArtVertical } from "./docxWordArtFit";

/**
 * 锚定对象里的两种「水印」画法：
 * - 艺术字（VML v:textpath）：一行字拉伸铺满形状框（fitshape）。WPS 实测：横向按字的前进宽拉到框宽，
 *   纵向字号与基线按整串字的墨迹定（docxWordArtFit；trim 时墨迹贴满框高）；
 *   用 fillColor 和 fillOpacity 填充、不描边；旋转由外框（DocxAnchorFrame）做。
 * - 带亮度 / 对比度的图片（冲蚀）：SVG feComponentTransfer 线性映射。
 */

interface Box {
  /** 字号 100 时的起点与前进宽（getBBox）。 */
  x: number;
  width: number;
  /** 整串字的墨迹上下沿（em）；量不到为 null。 */
  ink: WordArtInk | null;
}

export function DocxWordArtText({ anchor, wordArt }: { anchor: DocxAnchor; wordArt: DocxWordArt }) {
  const width = emuToPx(anchor.widthEmu);
  const height = emuToPx(anchor.heightEmu);
  const textRef = useRef<SVGTextElement>(null);
  const [box, setBox] = useState<Box | null>(null);
  const fontEpoch = useDocxFontEpoch();
  const fontFamily = cssFontFamily(wordArt.fontFamily) ?? undefined;

  // 字号 100 时字的前进宽（getBBox）与墨迹上下沿（canvas）；网页字体到了重量。
  useLayoutEffect(() => {
    const b = textRef.current?.getBBox();
    if (!b || b.width <= 0 || b.height <= 0) return;
    const ink = measureInk(
      wordArt.text,
      fontFamily,
      Boolean(wordArt.bold),
      Boolean(wordArt.italic),
    );
    setBox((prev) =>
      prev &&
      prev.x === b.x &&
      prev.width === b.width &&
      prev.ink?.top === ink?.top &&
      prev.ink?.bottom === ink?.bottom
        ? prev
        : { x: b.x, width: b.width, ink },
    );
  }, [wordArt.text, fontFamily, wordArt.bold, wordArt.italic, fontEpoch]);

  const fill =
    anchor.fillColor && anchor.fillColor !== "none" ? colorValue(anchor.fillColor) : "transparent";
  // 没写 stroked="f" 的艺术字描字的轮廓（VML 缺省有线条）；线宽不随拉伸变。
  const stroke =
    anchor.lineColor && anchor.lineColor !== "none" ? colorValue(anchor.lineColor) : undefined;
  const scaleX = box ? width / box.width : 1;
  const vertical = box ? wordArtVertical(height, box.ink, Boolean(wordArt.trim)) : null;
  const transform =
    box && vertical
      ? `translate(${-box.x * scaleX} ${vertical.baselinePx}) scale(${scaleX} ${vertical.emPx / 100})`
      : undefined;
  return (
    <svg
      width={width}
      height={height}
      style={{ display: "block", overflow: "visible", visibility: box ? undefined : "hidden" }}
      aria-hidden
    >
      <g transform={transform}>
        <text
          ref={textRef}
          x={0}
          y={0}
          fontFamily={fontFamily}
          fontSize={100}
          fontWeight={wordArt.bold ? "bold" : undefined}
          fontStyle={wordArt.italic ? "italic" : undefined}
          fill={fill}
          fillOpacity={anchor.fillOpacity ?? undefined}
          stroke={stroke}
          strokeWidth={stroke ? Math.max(emuToPx(anchor.lineWidthEmu ?? 9525), 0.5) : undefined}
          vectorEffect={stroke ? "non-scaling-stroke" : undefined}
          style={{ whiteSpace: "pre" }}
        >
          {wordArt.text}
        </text>
      </g>
    </svg>
  );
}

/**
 * 直线：沿外框对角线画，线宽居中压在几何线上（与 Word / WPS 同口径），平头端点。
 * 外框宽或高常为 0，svg 至少留 1px 并允许溢出，线不会被裁掉。
 */
export function DocxAnchorLine({ anchor }: { anchor: DocxAnchor }) {
  if (!anchor.lineColor || anchor.lineColor === "none") return null;
  const width = emuToPx(anchor.widthEmu);
  const height = emuToPx(anchor.heightEmu);
  // 线宽缺省 0.75pt（DrawingML a:ln、VML strokeweight 的缺省值）。
  const strokeWidth = Math.max(emuToPx(anchor.lineWidthEmu ?? EMU_PER_PX), 0.5);
  const ends = anchorLineEnds(width, height, Boolean(anchor.flipH), Boolean(anchor.flipV));
  return (
    <svg
      width={Math.max(width, 1)}
      height={Math.max(height, 1)}
      style={{ display: "block", overflow: "visible" }}
      aria-hidden
    >
      <line {...ends} stroke={colorValue(anchor.lineColor)} strokeWidth={strokeWidth} />
    </svg>
  );
}

/** 锚定对象里不是文字块的内容（艺术字 / 图片 / 直线）；文本框返回 null，由调用方画文字块。 */
export function DocxAnchorArtwork({ anchor }: { anchor: DocxAnchor }) {
  if (anchor.wordArt) return <DocxWordArtText anchor={anchor} wordArt={anchor.wordArt} />;
  if (anchorIsLine(anchor)) return <DocxAnchorLine anchor={anchor} />;
  if (!anchor.relationshipId) return null;
  const width = emuToPx(anchor.widthEmu);
  const height = emuToPx(anchor.heightEmu);
  return anchor.imageAdjust ? (
    <DocxAdjustedPicture
      relationshipId={anchor.relationshipId}
      width={width}
      height={height}
      adjust={anchor.imageAdjust}
    />
  ) : (
    <DocxPicture
      relationshipId={anchor.relationshipId}
      width={width}
      height={height}
      style={{ display: "block" }}
    />
  );
}

function DocxAdjustedPicture({
  relationshipId,
  width,
  height,
  adjust,
}: {
  relationshipId: string;
  width: number;
  height: number;
  adjust: DocxImageAdjust;
}) {
  const id = `docx-img-adjust-${useId().replace(/:/g, "")}`;
  const { slope, intercept } = imageAdjustTransfer(adjust);
  const fn = { type: "linear" as const, slope, intercept };
  return (
    <>
      <svg width={0} height={0} style={{ position: "absolute" }} aria-hidden>
        <filter id={id} colorInterpolationFilters="sRGB">
          <feComponentTransfer>
            <feFuncR {...fn} />
            <feFuncG {...fn} />
            <feFuncB {...fn} />
          </feComponentTransfer>
        </filter>
      </svg>
      <DocxPicture
        relationshipId={relationshipId}
        width={width}
        height={height}
        style={{ display: "block", filter: `url(#${id})` }}
      />
    </>
  );
}
