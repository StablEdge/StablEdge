/**
 * 对话区里的媒体元素与右键识别（方案 §5）：缩略图 / 图片 / 视频 chip 打上 `data-media-*`，
 * 对话区统一右键入口先识别它们，命中后渲染媒体菜单。
 */
import { threadIdOfNode } from "../../chat/composerInsert";
import { pathItem, sourceKeyOf } from "../viewer/mediaSource";
import { MEDIA_DATA_ATTR, MEDIA_DEFAULT_IMAGE_NAME } from "../viewer/mediaViewerConstants";
import type { MediaItem, MediaKind } from "../viewer/mediaViewerTypes";

export interface MediaTarget {
  item: MediaItem;
  threadId: string | null;
}

const MEDIA_SELECTOR = `[${MEDIA_DATA_ATTR.KIND}]`;
const BLOB_URL_PREFIX = "blob:";

function isMediaKind(value: string | null): value is MediaKind {
  return value === "image" || value === "video";
}

/**
 * 渲染到媒体元素上的属性。没有路径时只把短的 blob URL 写进 `data-media-src`；
 * data URL 可能有几 MB，不再复制一份到属性里，右键时从元素自己的 `<img src>` 读。
 */
export function mediaDataAttrs(
  item: Pick<MediaItem, "kind" | "name" | "path" | "src">,
): Record<string, string> {
  const attrs: Record<string, string> = {
    [MEDIA_DATA_ATTR.KIND]: item.kind,
    [MEDIA_DATA_ATTR.NAME]: item.name,
  };
  if (item.path) attrs[MEDIA_DATA_ATTR.PATH] = item.path;
  else if (item.src?.startsWith(BLOB_URL_PREFIX)) attrs[MEDIA_DATA_ATTR.SRC] = item.src;
  return attrs;
}

function imageSrcOf(host: HTMLElement): string | null {
  const image = host instanceof HTMLImageElement ? host : host.querySelector("img");
  return image?.getAttribute("src") || null;
}

/** 事件目标是否落在媒体元素上（卡片右键据此让位）。 */
export function isMediaElement(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(MEDIA_SELECTOR) !== null;
}

/** 从 DOM 元素读出媒体项；不是媒体元素返回 null。 */
export function mediaTargetOfElement(element: Element | null): MediaTarget | null {
  const host = element?.closest<HTMLElement>(MEDIA_SELECTOR);
  if (!host) return null;
  const kind = host.getAttribute(MEDIA_DATA_ATTR.KIND);
  if (!isMediaKind(kind)) return null;
  const name = host.getAttribute(MEDIA_DATA_ATTR.NAME) ?? "";
  const path = host.getAttribute(MEDIA_DATA_ATTR.PATH);
  const src = host.getAttribute(MEDIA_DATA_ATTR.SRC) ?? (path ? null : imageSrcOf(host));
  let item: MediaItem | null = null;
  if (path) item = pathItem(path, kind, name || undefined);
  else if (src)
    item = { kind, name: name || MEDIA_DEFAULT_IMAGE_NAME, src, sourceKey: sourceKeyOf({ src }) };
  return item ? { item, threadId: threadIdOfNode(host) } : null;
}
