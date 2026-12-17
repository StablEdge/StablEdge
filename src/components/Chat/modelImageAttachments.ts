/**
 * 发送 / 粘贴时按模型图片通道白名单（`modelImageMedia.ts`）挑出图片附件。
 *
 * - `modelImageAttachmentsOf`：输入框附件 → 请求里的 `imageAttachments`（svg 不在内，按文件附件发）。
 * - `modelImageFilesOf`：剪贴板条目 → 走图片粘贴的 File；image/svg+xml 等按文本 / 文件处理。
 */

import type { AttachedFile } from "./chatInput";
import { isImageFile } from "./fileKindUtils";
import { imageMediaTypeOfName, isModelImageInputMediaType } from "./modelImageMedia";

export interface ModelImageAttachment {
  path: string;
  name: string;
  mime_type: string;
}

/** 附件里能发成模型图片的项（需有落盘路径），`mime_type` 按扩展名推断。 */
export function modelImageAttachmentsOf(files: readonly AttachedFile[]): ModelImageAttachment[] {
  return files
    .filter((f) => isImageFile(f.name) && f.path)
    .map((f) => ({
      path: f.path,
      name: f.name,
      mime_type: imageMediaTypeOfName(f.name),
    }));
}

/** 剪贴板条目里属于模型图片通道格式的文件。 */
export function modelImageFilesOf(items: DataTransferItemList): File[] {
  const imageFiles: File[] = [];
  for (const item of Array.from(items)) {
    if (isModelImageInputMediaType(item.type)) {
      const f = item.getAsFile();
      if (f) imageFiles.push(f);
    }
  }
  return imageFiles;
}

/** 剪贴板条目里有没有图片通道以外的文件（资源管理器复制的文档等，需要 Host 给真实路径）。 */
export function hasNonImageFile(items: DataTransferItemList): boolean {
  return Array.from(items).some(
    (item) => item.kind === "file" && !isModelImageInputMediaType(item.type),
  );
}
