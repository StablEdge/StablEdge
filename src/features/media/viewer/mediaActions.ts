/**
 * 媒体的操作（方案 §5）：另存为、复制图片、复制路径、添加到输入框、在文件夹中显示。
 * 菜单和查看器顶栏共用；失败只提示，不抛给界面（查看器开着时进它的错误条）。
 */
import { i18n } from "../../../i18n";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { ERROR_CODE } from "../../../platform/errorCodes";
import { pickSaveFilePath, type DialogFilter } from "../../../platform/dialog";
import { CommandError, invokeCmd } from "../../../platform/invoke";
import { deliverPathsToChat } from "../../../platform/localFileDrag";
import { logger } from "../../../platform/log";
import { isMacOS } from "../../../platform/os";
import { getLocalFileUrl } from "../../../utils/localFileUrl";
import { useSystemReminderStore, type SystemReminderTone } from "../../system-reminders";
import {
  MEDIA_FAILURE_KIND,
  MEDIA_FALLBACK_NAME_PREFIX,
  MEDIA_I18N_NS,
  MEDIA_PNG_EXTENSION,
  MEDIA_PNG_MIME,
  MEDIA_SAVE_FILTERS,
  MEDIA_TOAST_ID_PREFIX,
  MEDIA_TOAST_MS,
} from "./mediaViewerConstants";
import { mediaClipboardPath, mediaClipboardPathSync } from "./mediaClipboardPath";
import type { MediaItem } from "./mediaViewerTypes";
import { useMediaViewerStore } from "./mediaViewerStore";
import { base64OfDataUrl, dataUrlToBlob, toPngDataUrl } from "./pngEncode";

const EXTENSION_RE = /\.[a-z0-9]{1,8}$/i;
const REMOTE_URL_RE = /^https?:\/\//i;
/** Tauri 资源协议在 Windows 上也是 http(s) 形式，它指向本机文件，不是网络图片。 */
const ASSET_HOST_RE = /^https?:\/\/asset\.localhost\//i;
/** 有专门文案的宿主错误码；其余走通用失败文案。 */
const KNOWN_SAVE_ERRORS: ReadonlySet<string> = new Set([
  ERROR_CODE.MEDIA_SAVE_DEST_DENIED,
  ERROR_CODE.MEDIA_SAVE_SAME_PATH,
  ERROR_CODE.MEDIA_WRITE_TOO_LARGE,
]);

export const mediaT = (key: string, options?: Record<string, unknown>) =>
  i18n.t(key, { ns: MEDIA_I18N_NS, ...options });
const t = mediaT;

/** 媒体操作结果提示：同一 kind 只保留一条。 */
export function notifyMedia(
  kind: string,
  tone: SystemReminderTone,
  title: string,
  message?: string,
): void {
  useSystemReminderStore.getState().upsert({
    id: `${MEDIA_TOAST_ID_PREFIX}${kind}`,
    tone,
    title,
    message,
    autoDismissMs: MEDIA_TOAST_MS,
  });
}

const notify = notifyMedia;

/**
 * 失败提示：查看器开着时放进它的错误条（应用提醒层级低于查看器，会被遮罩盖住），
 * 否则走应用提醒。
 */
export function reportMediaFailure(kind: string, title: string, message?: string): void {
  const viewer = useMediaViewerStore.getState();
  if (viewer.items.length > 0) viewer.showError({ title, message });
  else notify(kind, "warning", title, message);
}

export function mediaSaveFilters(key: keyof typeof MEDIA_SAVE_FILTERS): DialogFilter[] {
  return MEDIA_SAVE_FILTERS[key].map((filter) => ({
    name: filter.name,
    extensions: [...filter.extensions],
  }));
}

/** 没有路径的图另存成 PNG：用原名（换成 .png），没有原名用 `image-<时间戳>.png`。 */
export function pngFileName(name: string, now: number = Date.now()): string {
  const stem = name.replace(EXTENSION_RE, "").trim();
  return `${stem || `${MEDIA_FALLBACK_NAME_PREFIX}${now}`}.${MEDIA_PNG_EXTENSION}`;
}

/** 可直接显示的地址：已有 src 用 src，否则经宿主读成 data URL。 */
export function loadMediaSrc(item: MediaItem): Promise<string> {
  if (item.src) return Promise.resolve(item.src);
  if (!item.path) return Promise.reject(new Error("media item has no source"));
  return getLocalFileUrl(item.path);
}

/** 宿主写文件错误码里有专门文案的，返回对应文案；其余返回 undefined（只显示标题）。 */
export function mediaCommandErrorMessage(error: unknown): string | undefined {
  const code = CommandError.is(error) ? error.code : "";
  return KNOWN_SAVE_ERRORS.has(code) ? t(`mediaViewer.error.${code}`) : undefined;
}

function reportSaveError(error: unknown): void {
  logger.warn("[media] 另存失败", error);
  reportMediaFailure(
    MEDIA_FAILURE_KIND.SAVE,
    t("mediaViewer.saveFailed"),
    mediaCommandErrorMessage(error),
  );
}

/** 另存为：有路径时复制原文件，只有 data URL 时转 PNG 写出。返回写入路径，取消返回 null。 */
export async function saveMediaAs(item: MediaItem): Promise<string | null> {
  try {
    const hasPath = Boolean(item.path);
    const destPath = await pickSaveFilePath({
      defaultPath: hasPath ? item.name : pngFileName(item.name),
      filters: mediaSaveFilters(hasPath ? item.kind : MEDIA_PNG_EXTENSION),
    });
    if (!destPath) return null;
    const scopeToken = requireAccountScopeToken();
    const saved = item.path
      ? await invokeCmd(CMD.MEDIA_SAVE_COPY, { srcPath: item.path, destPath, scopeToken })
      : await invokeCmd(CMD.MEDIA_WRITE_IMAGE, {
          base64Png: base64OfDataUrl(await toPngDataUrl(await loadMediaSrc(item))),
          srcPath: null,
          destPath,
          threadId: null,
          fileName: pngFileName(item.name),
          scopeToken,
        });
    notify("saved", "info", t("mediaViewer.saved"), saved);
    return saved;
  } catch (error) {
    reportSaveError(error);
    return null;
  }
}

async function loadPngBlob(item: MediaItem): Promise<Blob> {
  return dataUrlToBlob(await toPngDataUrl(await loadMediaSrc(item)));
}

/**
 * 复制图片到剪贴板（PNG，Q12）。
 *
 * macOS：应用里 WKWebView 的 `clipboard.write`（`ClipboardItem`）一律被拒（NotAllowedError），
 * 手势内同步发出（§44 的做法）也一样，所以改由宿主经 NSPasteboard 写入（保护清单 §61）：
 * 这里只负责转 PNG，base64 交给 `clipboard_write_image`。Windows（WebView2）维持原来的先取后写。
 */
export async function copyMediaImage(item: MediaItem): Promise<boolean> {
  try {
    if (isMacOS()) {
      const png = await toPngDataUrl(await loadMediaSrc(item));
      await invokeCmd(CMD.CLIPBOARD_WRITE_IMAGE, { base64Png: base64OfDataUrl(png) });
    } else {
      const png = await loadPngBlob(item);
      await navigator.clipboard.write([new ClipboardItem({ [MEDIA_PNG_MIME]: png })]);
    }
    notify("copied", "info", t("mediaViewer.imageCopied"));
    return true;
  } catch (error) {
    logger.warn("[media] 复制图片失败", error);
    notify("copyFailed", "warning", t("mediaViewer.copyFailed"));
    return false;
  }
}

/** 网络图片的地址（http / https，不含应用内资源协议）；不是网络图片返回 null。 */
export function remoteImageUrl(item: Pick<MediaItem, "src">): string | null {
  const src = item.src ?? "";
  return REMOTE_URL_RE.test(src) && !ASSET_HOST_RE.test(src) ? src : null;
}

/**
 * 复制路径 / 图片链接：本机文件写入还原后的绝对路径（见 `mediaClipboardPath`），
 * 网络图片写入它的 URL；成功给「已复制」提示。data / blob 内联图没有可复制的链接。
 * 能同步还原时不 await，保证写剪贴板仍在点击的用户手势里（WKWebView 要求）。
 */
export async function copyMediaPath(item: MediaItem): Promise<boolean> {
  const { path } = item;
  if (!path && !remoteImageUrl(item)) return false;
  try {
    const text = path
      ? (mediaClipboardPathSync(path) ?? (await mediaClipboardPath(path)))
      : remoteImageUrl(item);
    if (!text) return false;
    await navigator.clipboard.writeText(text);
    notify("pathCopied", "info", t("actions.copied"), text);
    return true;
  } catch (error) {
    logger.warn("[media] 复制路径失败", error);
    return false;
  }
}

/**
 * 添加到输入框（与文件树「添加到对话」同一个投递入口）；没有可投递的输入框时返回 false。
 * 没有本机路径的内联图片：给了所在对话时先转 PNG 写进该对话的附件目录再投递，失败抛出。
 */
export function addMediaToComposer(
  item: MediaItem,
  threadId?: string | null,
): boolean | Promise<boolean> {
  if (item.path) return deliverPathsToChat([item.path]);
  if (!canAttachInlineMedia(item, threadId)) return false;
  return attachInlineImage(item, threadId);
}

/** 内联图片（没有路径）能否引入对话：要知道写进哪个对话的附件目录。 */
export function canAttachInlineMedia(
  item: Pick<MediaItem, "kind" | "path" | "src">,
  threadId: string | null | undefined,
): threadId is string {
  return item.kind === "image" && !item.path && Boolean(item.src) && Boolean(threadId);
}

async function attachInlineImage(item: MediaItem, threadId: string): Promise<boolean> {
  const stored = await invokeCmd(CMD.MEDIA_WRITE_IMAGE, {
    base64Png: base64OfDataUrl(await toPngDataUrl(await loadMediaSrc(item))),
    srcPath: null,
    destPath: null,
    threadId,
    fileName: pngFileName(item.name),
    scopeToken: requireAccountScopeToken(),
  });
  return deliverPathsToChat([stored]);
}

export async function revealMedia(item: MediaItem): Promise<void> {
  if (!item.path) return;
  try {
    await invokeCmd(CMD.FS_REVEAL_IN_EXPLORER, { path: item.path });
  } catch (error) {
    logger.warn("[media] 定位失败", error);
  }
}
