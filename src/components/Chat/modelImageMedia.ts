/**
 * 发给模型的图片通道白名单（与本地预览区分）。
 *
 * Anthropic / OpenAI 的 image block 只接受 png / jpeg / gif / webp；bmp 由 sidecar 用 PIL 转成
 * JPEG 后才进 image block。SVG 是矢量文本：本地照常按图片预览，发给模型时按普通文件附件
 * （`<file:>` 标记 + 路径，由模型用 text_file 读取）。
 *
 * 三端各定义一份，值必须一致（`modelImageMedia.test.ts` 跨端锁定）：
 * - Python：`python/app/api/agent/image_media_constants.py` 的 `MODEL_IMAGE_MEDIA_TYPES`
 * - Rust：`src-tauri/src/commands/file_manager/manifest.rs` 的 `MODEL_IMAGE_MEDIA_TYPES`
 */

export const MODEL_IMAGE_MEDIA_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

/** 入口额外接受、由 sidecar 转码成 JPEG 的位图（与 Rust `MODEL_IMAGE_CONVERTIBLE_MEDIA_TYPES` 一致）。 */
export const MODEL_IMAGE_CONVERTIBLE_MEDIA_TYPES: ReadonlySet<string> = new Set(["image/bmp"]);

/** 非标准写法 → 标准 media type。 */
const MEDIA_TYPE_ALIASES: Readonly<Record<string, string>> = { "image/jpg": "image/jpeg" };

/** 模型图片附件扩展名 → media type（与 `fileTypes.ts` 的 `modelViewable` 一致）。 */
const IMAGE_MEDIA_TYPE_BY_EXT: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
};

/** 扩展名推不出时的兜底（与历史 `image/${ext || "png"}` 的缺省一致）。 */
const FALLBACK_IMAGE_MEDIA_TYPE = "image/png";

/** 媒体类型 → 粘贴落盘时用的扩展名。 */
const EXT_BY_IMAGE_MEDIA_TYPE: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
};

/** 去参数、去空白、转小写并归一别名：`IMAGE/JPG; charset=x` → `image/jpeg`。 */
export function normalizeMediaType(raw: string | null | undefined): string {
  const base = (raw ?? "").split(";", 1)[0].trim().toLowerCase();
  return MEDIA_TYPE_ALIASES[base] ?? base;
}

/** 剪贴板 / 拖入的 MIME 能否进模型图片通道（白名单 + 可转码位图；svg 不行）。 */
export function isModelImageInputMediaType(raw: string | null | undefined): boolean {
  const media = normalizeMediaType(raw);
  return MODEL_IMAGE_MEDIA_TYPES.has(media) || MODEL_IMAGE_CONVERTIBLE_MEDIA_TYPES.has(media);
}

/** 粘贴图片落盘用的扩展名；不在通道内的类型返回 `undefined`。 */
export function imageExtOfMediaType(raw: string | null | undefined): string | undefined {
  return EXT_BY_IMAGE_MEDIA_TYPE[normalizeMediaType(raw)];
}

/** 图片附件的 `mime_type`：按扩展名（大小写不敏感）推断，jpg 归一为 image/jpeg。 */
export function imageMediaTypeOfName(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return IMAGE_MEDIA_TYPE_BY_EXT[ext] ?? FALLBACK_IMAGE_MEDIA_TYPE;
}
