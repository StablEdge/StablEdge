import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ImagePreview } from "./ImagePreview";
import { svgBlobUrl } from "./svgPreviewSource";

export const SVG_PREVIEW_TEST_ID = "editor-svg-preview";
export const SVG_RENDER_FAILED_TEST_ID = "editor-svg-render-failed";

interface SvgPreviewProps {
  /** 编辑缓冲区里的源码（含未保存的修改）。 */
  content: string;
  /** 文件路径：作缩放重置键，改源码时保留当前缩放；右键菜单（转 PNG / JPG 等）按它读原 svg。 */
  path: string;
  name: string;
  /** 当前对话，透传给右键菜单。 */
  threadId?: string | null;
}

/**
 * SVG 渲染预览：源码转成 blob 地址交给图片画布（缩放 / 旋转与图片预览一致）。
 * 源码改动即时重绘；当前源码无法解码时在顶部提示，切到「源码」修正即可。
 */
export function SvgPreview({ content, path, name, threadId = null }: SvgPreviewProps) {
  const { t } = useTranslation("editor");
  const [src, setSrc] = useState("");
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  useEffect(() => {
    const next = svgBlobUrl(content);
    setSrc(next);
    return () => URL.revokeObjectURL(next);
  }, [content]);

  if (!src) return null;
  const failed = failedSrc === src;
  return (
    <div className="flex h-full flex-col">
      {failed && (
        <div
          role="status"
          data-testid={SVG_RENDER_FAILED_TEST_ID}
          className="shrink-0 border-b border-line bg-surface-elevated px-3 py-1.5 text-caption text-fg-muted"
        >
          {t("file.svgRenderFailed")}
        </div>
      )}
      <div className="min-h-0 flex-1">
        <ImagePreview
          dataUrl={src}
          name={name}
          resetKey={path}
          onImageError={() => setFailedSrc(src)}
          testId={SVG_PREVIEW_TEST_ID}
          path={path}
          threadId={threadId}
          menuReadsPath
        />
      </div>
    </div>
  );
}
