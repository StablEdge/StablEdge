import { useId, useMemo } from "react";
import { renderSlidePreviewHtml } from "../render/pptxPreviewHtml";
import type { PptxModel } from "../model/pptxModel";

interface PptxSlidePreviewProps {
  model: PptxModel;
  slideIndex: number;
  /** 预览基准宽度（CSS px）；高度按幻灯片真实比例推导。 */
  widthPx: number;
}

/**
 * 只读幻灯片预览：宿主本地生成的自包含 HTML（绝对定位 shape tree）。
 * 内容为本地解析结果、文本已转义、图片为内联 data URL，无远程资源。
 */
export function PptxSlidePreview({ model, slideIndex, widthPx }: PptxSlidePreviewProps) {
  const svgIdScope = useId();
  const preview = useMemo(
    () => renderSlidePreviewHtml(model, slideIndex, widthPx, `preview-${svgIdScope}`),
    [model, slideIndex, svgIdScope, widthPx],
  );
  if (!preview) return null;
  return (
    <div
      className="relative overflow-hidden bg-white"
      style={{ width: preview.widthPx, height: preview.heightPx }}
      dangerouslySetInnerHTML={{ __html: preview.html }}
    />
  );
}
