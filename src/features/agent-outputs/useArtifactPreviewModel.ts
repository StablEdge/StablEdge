/**
 * 单张大图卡和缩略图条小块共用的数据层：类型、缩略图、文本信息、菜单和主操作。
 *
 * 主操作（设计稿说明 §2）：图片进媒体查看器（`openImageLightbox`），html 在 StablEdge 浏览器里预览，
 * 其余按「打开方式」设置打开（与产物栏行卡点击一致，插件包照旧去安装审阅）。
 * 文件已不在原位置时主操作不可用。
 */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { openImageLightbox } from "../../components/Chat/imageLightboxStore";
import { logger } from "../../platform/log";
import { ARTIFACT_PRIMARY, artifactKindOf, artifactMetaParts } from "./artifactKind";
import { resolveArtifactPath } from "./artifactPath";
import type { ArtifactItem } from "./types";
import { useArtifactCardMenu } from "./useArtifactCardMenu";
import { useArtifactTextMeta } from "./useArtifactTextMeta";
import { ARTIFACT_THUMB_STATUS, useArtifactThumb } from "./useArtifactThumb";

const META_SEPARATOR = " · ";

export function useArtifactPreviewModel(
  item: ArtifactItem,
  { withType, withTitle }: { withType: boolean; withTitle: boolean },
) {
  const { t } = useTranslation("artifacts");
  const kindSpec = useMemo(() => artifactKindOf(item.fileName), [item.fileName]);
  const thumb = useArtifactThumb(item);
  const text = useArtifactTextMeta(item, thumb.path);
  const missing = thumb.state.status === ARTIFACT_THUMB_STATUS.MISSING;
  const menu = useArtifactCardMenu(item, { missing });
  const { actions } = menu;

  const meta = artifactMetaParts(item, kindSpec, text, {
    withType,
    withTitle,
    linesLabel: (lines) => t("card.lines", { n: lines }),
  }).join(META_SEPARATOR);

  const viewImage = () => {
    const open = (path: string) =>
      openImageLightbox({ path, name: item.fileName, threadId: item.threadId ?? null });
    if (thumb.path) {
      open(thumb.path);
      return;
    }
    // 还没进视口就被键盘触发：照样先 resolve，绝不拿 storedPath 直接开。
    void resolveArtifactPath(item)
      .then(open)
      .catch((error: unknown) => logger.error("artifact view image resolve error:", error));
  };

  const runPrimary = () => {
    if (missing || actions.busy) return;
    if (kindSpec.primary === ARTIFACT_PRIMARY.VIEW_IMAGE) viewImage();
    else if (kindSpec.primary === ARTIFACT_PRIMARY.PREVIEW) actions.openInBrowserTab();
    else actions.openDefault();
  };

  return {
    kindSpec,
    thumb,
    text,
    missing,
    meta,
    menu,
    actions,
    runPrimary,
    displayTitle: item.title?.trim() || item.fileName,
  };
}

export type ArtifactPreviewModel = ReturnType<typeof useArtifactPreviewModel>;
