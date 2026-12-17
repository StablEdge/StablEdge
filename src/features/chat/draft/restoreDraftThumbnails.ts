/**
 * 草稿还原后补回图片附件的缩略图（Q-286-3）。粘贴 / 截图的缩略图是 `blob:` 地址，只活在
 * 那次运行里，草稿原文只记了落盘路径；还原出来的图片只剩一个文件 chip。这里按落盘路径向宿主
 * 要缩略图，拿到后把编辑区里的 chip 换成图片样式、附件列表补上 `thumbnailUrl`。
 * 缩略图只是外观：读不到（文件已删、不是图片）就保持文件 chip，不影响发送。
 */
import type { Dispatch, SetStateAction } from "react";
import { createFileChip, FILE_ATTR, type AttachedFile } from "../../../components/Chat/chatInput";
import { isImageFile } from "../../../components/Chat/fileKindUtils";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { DRAFT_THUMBNAIL_PATH_PATTERN } from "./constants";

export function needsDraftThumbnail(file: AttachedFile): boolean {
  return (
    !file.thumbnailUrl &&
    !file.isDirectory &&
    isImageFile(file.name) &&
    DRAFT_THUMBNAIL_PATH_PATTERN.test(file.path)
  );
}

async function restoreOne(
  el: HTMLElement,
  file: AttachedFile,
  setAttachedFiles: Dispatch<SetStateAction<AttachedFile[]>>,
): Promise<void> {
  try {
    const { thumbnail_data_url: thumbnailUrl } = await invokeCmd(CMD.FS_READ_IMAGE_THUMBNAIL, {
      path: file.path,
    });
    // 等缩略图期间用户可能已删掉这个附件：chip 不在了就不再补。
    const chip = el.querySelector(`[${FILE_ATTR}="${file.id}"]`);
    if (!thumbnailUrl || !chip?.isConnected) return;
    chip.replaceWith(createFileChip({ ...file, thumbnailUrl }));
    setAttachedFiles((prev) =>
      prev.map((item) => (item.id === file.id ? { ...item, thumbnailUrl } : item)),
    );
  } catch (error) {
    logger.warn(`[draft] 还原缩略图失败 file=${file.id}`, error);
  }
}

export function restoreDraftThumbnails(
  el: HTMLElement,
  files: readonly AttachedFile[],
  setAttachedFiles: Dispatch<SetStateAction<AttachedFile[]>>,
): Promise<void> {
  const targets = files.filter(needsDraftThumbnail);
  return Promise.all(targets.map((file) => restoreOne(el, file, setAttachedFiles))).then(
    () => undefined,
  );
}
