import type { StorageObject } from "../../api/storageApi";
import { fileTypeOfExt } from "../editor/fileTypes";

export type PreviewKind = "text" | "image" | "video" | "audio" | "pdf" | "unsupported";

/** 文件名的扩展名（小写、不含点）；没有时为空串。 */
export function extension(name: string): string {
  const index = name.lastIndexOf(".");
  return index > -1 ? name.slice(index + 1).toLowerCase() : "";
}

/** 云盘预览类型：扩展名走类型注册表，MIME 只作未登记扩展名时的补充。 */
export function previewKind(file: Pick<StorageObject, "name" | "mime_type">): PreviewKind {
  const mime = file.mime_type?.toLowerCase() ?? "";
  const spec = fileTypeOfExt(extension(file.name));
  const playable = spec?.traits.has("webPlayable") ?? false;
  if (mime.startsWith("text/") || spec?.inApp === "text") return "text";
  if (mime.startsWith("image/") || spec?.inApp === "image") return "image";
  if (mime.startsWith("video/") || (playable && spec?.visual !== "audio")) return "video";
  if (mime.startsWith("audio/") || (playable && spec?.visual === "audio")) return "audio";
  if (mime === "application/pdf" || spec?.inApp === "pdf") return "pdf";
  return "unsupported";
}

/** 交给宿主下载到缓存、再用宿主签发的本地预览地址播放 / 显示的类型（不经 IPC 拼 Blob）。 */
export type HostPreviewKind = Extract<PreviewKind, "pdf" | "video" | "audio">;

export function isHostPreviewKind(kind: PreviewKind): kind is HostPreviewKind {
  return kind === "pdf" || kind === "video" || kind === "audio";
}

/** 图片扩展名 → MIME（与 `fileTypes.ts` 里 inApp 为 image 的扩展名一致）。 */
const IMAGE_MEDIA_TYPE_BY_EXT: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  ico: "image/x-icon",
  svg: "image/svg+xml",
  avif: "image/avif",
};

/**
 * 图片预览用的 Blob 类型：先按扩展名取；扩展名查不到时才用服务端给的 `image/*`。
 * 服务端把对象存成 octet-stream 时，按它转出来的 data URL 渲染不出来。
 */
export function imageMediaType(file: Pick<StorageObject, "name" | "mime_type">): string {
  const byExt = IMAGE_MEDIA_TYPE_BY_EXT[extension(file.name)];
  if (byExt) return byExt;
  const mime = file.mime_type?.toLowerCase() ?? "";
  return mime.startsWith("image/") ? mime : "";
}
