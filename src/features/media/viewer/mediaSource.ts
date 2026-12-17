/**
 * 媒体来源的纯函数：判类型、取文件名、生成去重键、从正文抽图片来源。
 */
import { fileHasTrait, isWebPlayableVideoExt } from "../../../components/editor/fileTypes";
import { extOf } from "../../../components/editor/fileKind";
import { fileUrlToLocalPath } from "../../../components/Chat/localPathRef";
import { resolveWorkspacePath } from "../../../stores/workspacePath";
import { MEDIA_DEFAULT_IMAGE_NAME } from "./mediaViewerConstants";
import type { MediaItem, MediaKind } from "./mediaViewerTypes";

/** 浏览器可直接加载的图片地址（与 `markdownConfig` 的 MarkdownImage 同口径）。 */
const DIRECT_IMAGE_URL = /^(?:data:image\/|blob:|asset:|https:\/\/asset\.localhost\/)/i;
const WINDOWS_ABSOLUTE_PATH = /^[a-z]:[\\/]/i;
const FILE_URL = /^file:/i;
const SVG_EXT = "svg";
const UNSAFE_OR_UNKNOWN_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
/** Markdown `![alt](src "title")`；src 可被 `<>` 包住。 */
const MARKDOWN_IMAGE_RE = /!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
/** HTML `<img ... src="...">`。 */
const HTML_IMAGE_RE = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
const HTML_ALT_RE = /\balt\s*=\s*["']([^"']*)["']/i;
const PATH_SEPARATORS = /[\\/]/;

export function baseName(path: string): string {
  return path.split(PATH_SEPARATORS).filter(Boolean).pop() ?? path;
}

/** 按扩展名判定媒体类型；不是图片也不是能在应用内播放的视频时返回 null。 */
export function mediaKindOfPath(path: string): MediaKind | null {
  const ext = extOf(path);
  if (fileHasTrait(ext, "modelViewable") || ext === SVG_EXT) return "image";
  if (isInlineVideoPath(path)) return "video";
  return null;
}

/** 能在查看器里播放的视频（判定见 `isWebPlayableVideoExt`）。 */
export function isInlineVideoPath(path: string): boolean {
  return isWebPlayableVideoExt(extOf(path));
}

/** 去重键：路径统一分隔符并转小写（Windows 路径大小写不敏感），URL 原样。 */
export function sourceKeyOf(item: { path?: string; src?: string }): string {
  if (item.path) return `path:${item.path.replace(/\\/g, "/").toLowerCase()}`;
  return `src:${item.src ?? ""}`;
}

export function pathItem(path: string, kind: MediaKind, name?: string): MediaItem {
  return { kind, name: name || baseName(path), path, sourceKey: sourceKeyOf({ path }) };
}

export function srcItem(src: string, name: string): MediaItem {
  return {
    kind: "image",
    name: name || MEDIA_DEFAULT_IMAGE_NAME,
    src,
    sourceKey: sourceKeyOf({ src }),
  };
}

/** Markdown / HTML 里的图片来源 → `{ direct } | { localPath }`；不安全或未知协议返回空。 */
export function resolveImageSource(raw: string): { direct?: string; localPath?: string } {
  const source = raw.trim();
  if (!source) return {};
  if (DIRECT_IMAGE_URL.test(source)) return { direct: source };
  if (WINDOWS_ABSOLUTE_PATH.test(source)) return { localPath: resolveWorkspacePath(source) };
  if (FILE_URL.test(source)) {
    const local = fileUrlToLocalPath(source);
    return local ? { localPath: resolveWorkspacePath(local) } : {};
  }
  if (UNSAFE_OR_UNKNOWN_SCHEME.test(source)) return {};
  try {
    return { localPath: resolveWorkspacePath(decodeURIComponent(source)) };
  } catch {
    return { localPath: resolveWorkspacePath(source) };
  }
}

/** 由一条图片来源构造查看项（解析失败返回 null）。 */
export function itemFromImageSource(raw: string, alt: string): MediaItem | null {
  const resolved = resolveImageSource(raw);
  if (resolved.localPath) return pathItem(resolved.localPath, "image", alt || undefined);
  if (resolved.direct) return srcItem(resolved.direct, alt || baseName(raw));
  return null;
}

/** 从助手正文里按出现顺序抽出 Markdown 与 HTML 图片。 */
export function extractContentImages(content: string): MediaItem[] {
  const found: Array<{ index: number; item: MediaItem }> = [];
  for (const match of content.matchAll(MARKDOWN_IMAGE_RE)) {
    const item = itemFromImageSource(match[2], match[1]);
    if (item) found.push({ index: match.index ?? 0, item });
  }
  for (const match of content.matchAll(HTML_IMAGE_RE)) {
    const alt = HTML_ALT_RE.exec(match[0])?.[1] ?? "";
    const item = itemFromImageSource(match[1], alt);
    if (item) found.push({ index: match.index ?? 0, item });
  }
  return found.sort((a, b) => a.index - b.index).map((entry) => entry.item);
}
