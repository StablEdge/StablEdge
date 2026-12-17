import { FILE_TYPE_REGISTRY, fileHasTrait, type FileVisualKind } from "../editor/fileTypes";

export type { FileVisualKind };

/** 图标分类：只含注册表里登记了 `visual` 的扩展名，其余为 generic。 */
export const EXT_KIND_MAP: Readonly<Record<string, FileVisualKind>> = Object.fromEntries(
  [...FILE_TYPE_REGISTRY].flatMap(([ext, spec]) => (spec.visual ? [[ext, spec.visual]] : [])),
);

export const KIND_COLORS: Record<FileVisualKind, string> = {
  pdf: "#e53935",
  spreadsheet: "#4caf50",
  document: "#2b579a",
  presentation: "#d04423",
  image: "#ff9800",
  video: "#7c3aed",
  audio: "#9c27b0",
  archive: "#795548",
  code: "#1572b6",
  markdown: "#1890ff",
  text: "#8c8c8c",
  generic: "#1677ff",
};

function extOf(name: string): string {
  return name.split(".").pop()?.toLowerCase() || "";
}

export function resolveFileKind(name: string): FileVisualKind {
  return EXT_KIND_MAP[extOf(name)] || "generic";
}

/**
 * 发给模型的图片通道闸门：只认 `modelViewable` 位图（png/jpg/jpeg/gif/webp/bmp）。
 * svg / ico 等本地仍按图片预览（见 {@link isPreviewImageFile}），但不进 `imageAttachments`。
 */
export function isImageFile(name: string): boolean {
  return fileHasTrait(extOf(name), "modelViewable");
}

/** 本地预览（缩略图 / 灯箱）按图片处理的文件，含 svg / ico。 */
export function isPreviewImageFile(name: string): boolean {
  return resolveFileKind(name) === "image";
}
