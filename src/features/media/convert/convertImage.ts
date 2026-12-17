/**
 * 图片「转为 PNG / JPG」：前端栅格化后经宿主 `media_write_image` 写出。
 *
 * 有本机路径：只给 `srcPath`，宿主写到原图同目录，重名自动加序号（`名 (1).png`）。
 * 没有路径（内联图）或原图目录不让写（应用数据目录、文件网关读不到）：退回另存对话框。
 */
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { pickSaveFilePath } from "../../../platform/dialog";
import { ERROR_CODE } from "../../../platform/errorCodes";
import { CommandError, invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { extOf } from "../../../components/editor/fileKind";
import { sanitizeFileTitle } from "../../chat/markdown-export/exportFileName";
import {
  loadMediaSrc,
  mediaCommandErrorMessage,
  mediaSaveFilters,
  mediaT as t,
  notifyMedia,
  reportMediaFailure,
} from "../viewer/mediaActions";
import { baseName } from "../viewer/mediaSource";
import { MEDIA_FAILURE_KIND, MEDIA_FALLBACK_NAME_PREFIX } from "../viewer/mediaViewerConstants";
import type { MediaItem } from "../viewer/mediaViewerTypes";
import { base64OfDataUrl } from "../viewer/pngEncode";
import {
  IMAGE_CONVERT_FORMATS,
  IMAGE_CONVERT_SPEC,
  type ImageConvertFormat,
} from "./imageConvertConstants";
import { rasterizeImage } from "./rasterize";

const EXTENSION_RE = /\.[a-z0-9]{1,8}$/i;
const DATA_URL_MIME_RE = /^data:([^;,]+)/i;
const CONVERTED_TOAST_KIND = "converted";
/** 原图目录写不了时改走另存对话框，而不是直接报错。 */
const FALLBACK_TO_DIALOG: ReadonlySet<string> = new Set([
  ERROR_CODE.MEDIA_SAVE_DEST_DENIED,
  ERROR_CODE.MEDIA_SAVE_SOURCE_DENIED,
]);

/** 图片当前的格式：先看路径 / 文件名的扩展名，再看 data URL 的 MIME；认不出返回 null。 */
export function currentImageFormat(
  item: Pick<MediaItem, "name" | "path" | "src">,
): ImageConvertFormat | null {
  const ext = extOf(item.path ?? item.name);
  const mime = DATA_URL_MIME_RE.exec(item.src ?? "")?.[1].toLowerCase();
  for (const format of IMAGE_CONVERT_FORMATS) {
    const spec = IMAGE_CONVERT_SPEC[format];
    if (spec.extensions.includes(ext) || (!ext && mime === spec.mime)) return format;
  }
  return null;
}

/** 能转成的格式：只对图片；已经是该格式的不列（PNG 只给「转为 JPG」，反之亦然）。 */
export function convertFormatsFor(
  item: Pick<MediaItem, "kind" | "name" | "path" | "src">,
): ImageConvertFormat[] {
  if (item.kind !== "image") return [];
  const current = currentImageFormat(item);
  return IMAGE_CONVERT_FORMATS.filter((format) => format !== current);
}

/**
 * 转换结果取名的依据：有本机路径就用路径里的文件名。对话里的图片 `name` 取的是 Markdown alt，
 * 与磁盘上的文件名不一定一致（如 alt 为 `svg1117`、文件是 `svg-1117.svg`），只在没有路径时用。
 */
export function convertSourceName(item: Pick<MediaItem, "name" | "path">): string {
  return item.path ? baseName(item.path) : item.name;
}

/**
 * `原名.png` / `原名.jpg`；文件名里 Windows 不允许的字符换成 `_`（规则同导出文件名），
 * 清理后为空用 `image-<时间戳>`。
 */
export function convertedFileName(
  name: string,
  format: ImageConvertFormat,
  now: number = Date.now(),
): string {
  const stem = name.trim().replace(EXTENSION_RE, "");
  return `${sanitizeFileTitle(stem, `${MEDIA_FALLBACK_NAME_PREFIX}${now}`)}.${format}`;
}

/** 栅格化并编码成目标格式，返回 base64 正文（JPG 透明处铺白）。 */
export async function encodeImageAs(src: string, format: ImageConvertFormat): Promise<string> {
  const { mime, quality, background } = IMAGE_CONVERT_SPEC[format];
  return base64OfDataUrl(await rasterizeImage(src, { mime, quality, background }));
}

interface WriteTarget {
  srcPath: string | null;
  destPath: string | null;
}

function writeImage(base64: string, fileName: string, target: WriteTarget) {
  return invokeCmd(CMD.MEDIA_WRITE_IMAGE, {
    base64Png: base64,
    srcPath: target.srcPath,
    destPath: target.destPath,
    threadId: null,
    fileName,
    scopeToken: requireAccountScopeToken(),
  });
}

/** 写到原图同目录；目录不让写时返回 null（交给另存对话框），其余失败抛出。 */
async function writeBesideSource(
  srcPath: string,
  base64: string,
  fileName: string,
): Promise<string | null> {
  try {
    return await writeImage(base64, fileName, { srcPath, destPath: null });
  } catch (error: unknown) {
    if (CommandError.is(error) && FALLBACK_TO_DIALOG.has(error.code)) return null;
    throw error;
  }
}

async function writeViaDialog(
  item: MediaItem,
  base64: string,
  fileName: string,
  format: ImageConvertFormat,
): Promise<string | null> {
  const destPath = await pickSaveFilePath({
    defaultPath: fileName,
    filters: mediaSaveFilters(format),
  });
  if (!destPath) return null;
  return writeImage(base64, fileName, { srcPath: item.path ?? null, destPath });
}

/** 转为 PNG / JPG。返回写入路径；用户取消或失败返回 null（失败已提示）。 */
export async function convertMediaImage(
  item: MediaItem,
  format: ImageConvertFormat,
): Promise<string | null> {
  try {
    const base64 = await encodeImageAs(await loadMediaSrc(item), format);
    const fileName = convertedFileName(convertSourceName(item), format);
    const beside = item.path ? await writeBesideSource(item.path, base64, fileName) : null;
    const saved = beside ?? (await writeViaDialog(item, base64, fileName, format));
    if (saved) notifyMedia(CONVERTED_TOAST_KIND, "info", t("mediaViewer.converted"), saved);
    return saved;
  } catch (error: unknown) {
    logger.warn("[media] 转换格式失败", error);
    reportMediaFailure(
      MEDIA_FAILURE_KIND.CONVERT,
      t("mediaViewer.convertFailed"),
      mediaCommandErrorMessage(error),
    );
    return null;
  }
}
