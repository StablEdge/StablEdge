/**
 * 查看器编辑模式的出口（方案 §6）：另存为…、插入对话、确定修改（只有输入框里打开的图），以及失败提示。
 * 都另写一张 PNG，不覆盖原图（Q7）：另存为写到用户选的路径，另外两个写进对话的附件目录。
 */
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { composerImageTargetOf } from "../../../platform/composerImageTargets";
import { pickSaveFilePath } from "../../../platform/dialog";
import { invokeCmd } from "../../../platform/invoke";
import { deliverPathsToChat } from "../../../platform/localFileDrag";
import { logger } from "../../../platform/log";
import { useChatStore } from "../../../stores/chatStore";
import {
  AnnotatorExportError,
  EXPORT_ERROR_ENCODE_FAILED,
  EXPORT_ERROR_IMAGE_LOAD_FAILED,
  EXPORT_ERROR_NO_CONTEXT,
  annotatedFileName,
} from "../image-editor/exportImage";
import {
  mediaCommandErrorMessage,
  mediaSaveFilters,
  mediaT as t,
  notifyMedia,
  reportMediaFailure,
} from "./mediaActions";
import {
  MEDIA_DEFAULT_IMAGE_NAME,
  MEDIA_PNG_EXTENSION,
  MEDIA_VIEWER_EDIT_ENABLED,
} from "./mediaViewerConstants";
import type { MediaItem } from "./mediaViewerTypes";
import { blobToBase64 } from "./pngEncode";

/** 编辑出口种类；也用作提示 id 的后缀（同类提示只留一条）。 */
export const MEDIA_EDIT_ACTION = { SAVE_AS: "saveAs", ATTACH: "attach", APPLY: "apply" } as const;
export type MediaEditAction = (typeof MEDIA_EDIT_ACTION)[keyof typeof MEDIA_EDIT_ACTION];

const EDIT_TOAST_PREFIX = "edit:";
const KNOWN_EXPORT_ERRORS: ReadonlySet<string> = new Set([
  EXPORT_ERROR_NO_CONTEXT,
  EXPORT_ERROR_ENCODE_FAILED,
  EXPORT_ERROR_IMAGE_LOAD_FAILED,
]);
const FAILURE_TITLE_KEY: Record<MediaEditAction, string> = {
  [MEDIA_EDIT_ACTION.SAVE_AS]: "mediaViewer.saveFailed",
  [MEDIA_EDIT_ACTION.ATTACH]: "imageEditor.attachFailed",
  [MEDIA_EDIT_ACTION.APPLY]: "imageEditor.applyFailed",
};

/** 已写入附件目录，但当前没有可投递的输入框。 */
export class MediaComposerUnavailableError extends Error {
  constructor() {
    super("no chat composer to deliver the edited image");
    this.name = "MediaComposerUnavailableError";
  }
}

/** 「确定修改」时输入框里的原图 chip 已经不在了（被删掉、已发出或输入框已关）。 */
export class MediaComposerChipGoneError extends Error {
  constructor() {
    super("the composer image chip is gone");
    this.name = "MediaComposerChipGoneError";
  }
}

/** 打开时能不能「确定修改」：只看来源 chip 还在不在某个输入框里。 */
export function canApplyToComposer(chipId: string | null | undefined): boolean {
  return !!chipId && composerImageTargetOf(chipId) !== null;
}

/** 只有图片能编辑；视频不给入口。 */
export function canEditMediaItem(item: MediaItem): boolean {
  return MEDIA_VIEWER_EDIT_ENABLED && item.kind === "image";
}

/** 默认文件名 `原名-标注.png`；没有原名的内联图用 `image-标注.png`。 */
export function editFileName(item: MediaItem): string {
  return annotatedFileName(item.name || MEDIA_DEFAULT_IMAGE_NAME, t("imageEditor.fileNameSuffix"));
}

/** 另存为…：选路径后写 PNG。返回写入路径，用户取消返回 null；失败抛出。 */
export async function saveEditedImage(item: MediaItem, blob: Blob): Promise<string | null> {
  const fileName = editFileName(item);
  const destPath = await pickSaveFilePath({
    defaultPath: fileName,
    filters: mediaSaveFilters(MEDIA_PNG_EXTENSION),
  });
  if (!destPath) return null;
  const saved = await invokeCmd(CMD.MEDIA_WRITE_IMAGE, {
    base64Png: await blobToBase64(blob),
    srcPath: item.path ?? null,
    destPath,
    threadId: null,
    fileName,
    scopeToken: requireAccountScopeToken(),
  });
  notifyMedia(`${EDIT_TOAST_PREFIX}saved`, "info", t("mediaViewer.saved"), saved);
  return saved;
}

/**
 * 编辑结果写进对话的附件目录，返回写入路径。还没有对话时（新对话草稿）写进草稿附件目录，
 * 和粘贴图片同一个口径（`media_write_image` 不接草稿）。
 */
async function storeEditedImage(
  blob: Blob,
  fileName: string,
  threadId: string | null,
): Promise<string> {
  const base64 = await blobToBase64(blob);
  const scopeToken = requireAccountScopeToken();
  if (threadId) {
    return invokeCmd(CMD.MEDIA_WRITE_IMAGE, {
      base64Png: base64,
      srcPath: null,
      destPath: null,
      threadId,
      fileName,
      scopeToken,
    });
  }
  const record = await invokeCmd(CMD.CHAT_ATTACHMENT_SAVE_PASTE, {
    base64Data: base64,
    fileName,
    threadId: "",
    scopeToken,
  });
  return record.stored_path;
}

/**
 * 插入对话：写进对话附件目录后作为一张新图投递给输入框；失败抛出。
 * 不知道图片属于哪个对话时（产物、文件树等来源）按当前对话处理。
 */
export async function attachEditedImage(
  item: MediaItem,
  blob: Blob,
  threadId: string | null,
): Promise<string> {
  const target = threadId ?? useChatStore.getState().activeThreadId ?? null;
  const path = await storeEditedImage(blob, editFileName(item), target);
  if (!deliverPathsToChat([path])) throw new MediaComposerUnavailableError();
  return path;
}

/**
 * 确定修改：写进输入框所在对话的附件目录，再把来源 chip 原位换成这张图；失败抛出。
 * 原图文件不动，只是输入框里不再引用它。
 */
export async function applyEditedImageToComposer(
  item: MediaItem,
  blob: Blob,
  chipId: string,
): Promise<string> {
  const owner = composerImageTargetOf(chipId);
  if (!owner) throw new MediaComposerChipGoneError();
  const fileName = editFileName(item);
  const path = await storeEditedImage(blob, fileName, owner.threadId());
  // 写盘期间用户可能删掉了 chip 或已经发出。
  if (!owner.owns(chipId)) throw new MediaComposerChipGoneError();
  owner.replace(chipId, {
    path,
    name: fileName,
    size: blob.size,
    thumbnailUrl: URL.createObjectURL(blob),
  });
  return path;
}

/** 失败原因 → 提示正文；没有专门文案时返回 undefined（只显示标题）。 */
export function mediaEditErrorMessage(error: unknown): string | undefined {
  if (error instanceof AnnotatorExportError) {
    return KNOWN_EXPORT_ERRORS.has(error.code) ? t(`imageEditor.error.${error.code}`) : undefined;
  }
  if (error instanceof MediaComposerUnavailableError) return t("imageEditor.error.noComposer");
  if (error instanceof MediaComposerChipGoneError) return t("imageEditor.error.chipGone");
  return mediaCommandErrorMessage(error);
}

export function reportMediaEditFailure(action: MediaEditAction, error: unknown): void {
  logger.warn("[media] 编辑结果导出失败", action, error);
  reportMediaFailure(
    `${EDIT_TOAST_PREFIX}${action}Failed`,
    t(FAILURE_TITLE_KEY[action]),
    mediaEditErrorMessage(error),
  );
}
