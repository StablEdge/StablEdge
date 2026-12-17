import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";

import { imageDataUrl, useDocxImage } from "./docxImageContext";

/**
 * 一张文档图片，按版式尺寸（未缩放 px）画：浏览器能画的直接 <img>；画不了的（EMF / WMF / TIFF、
 * 外链、缺部件）画同尺寸占位框，版面高度不变。占位文字用 CSS 生成内容（不是 DOM 文字），
 * 不进编辑读回、复制与比较口径。行内时与 <img> 一样以下边落在基线上（inline-block 无流内内容）。
 */
export function DocxPicture({
  relationshipId,
  width,
  height,
  style,
}: {
  relationshipId: string;
  width: number;
  height: number;
  style?: CSSProperties;
}) {
  const { t } = useTranslation("editor");
  const image = useDocxImage(relationshipId);
  const src = imageDataUrl(image);
  if (src) {
    return (
      <img
        data-docx-image={relationshipId}
        src={src}
        alt=""
        draggable={false}
        contentEditable={false}
        style={{ display: "inline-block", width, height, maxWidth: "none", ...style }}
      />
    );
  }
  const format = (image?.mime ?? "").replace(/^image\/(x-)?/, "").toUpperCase();
  return (
    <span
      data-docx-image={relationshipId}
      data-docx-image-placeholder=""
      data-label={t("office.docx.imageUnsupported", { format: format || "?" })}
      role="img"
      aria-label={t("office.docx.imageUnsupported", { format: format || "?" })}
      contentEditable={false}
      className="relative inline-block overflow-hidden border border-dashed border-line bg-surface-muted text-caption text-fg-subtle after:absolute after:inset-0 after:flex after:items-center after:justify-center after:text-center after:content-[attr(data-label)]"
      style={{ width, height, boxSizing: "border-box", ...style }}
    />
  );
}
