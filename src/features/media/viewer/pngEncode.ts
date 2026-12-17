/**
 * 把任意可显示的图片来源转成 PNG（另存只有 data URL 的图、写剪贴板都只认 PNG）。
 * 栅格化（含 SVG 按原尺寸）见 `convert/rasterize`。
 */
import { rasterizeImage } from "../convert/rasterize";
import { MEDIA_PNG_MIME } from "./mediaViewerConstants";

const DATA_URL_BASE64_MARK = ";base64,";
const PNG_DATA_URL_PREFIX = `data:${MEDIA_PNG_MIME}${DATA_URL_BASE64_MARK}`;

/** 来源 → PNG data URL；本身就是 PNG data URL 时原样返回。 */
export async function toPngDataUrl(src: string): Promise<string> {
  if (src.startsWith(PNG_DATA_URL_PREFIX)) return src;
  return rasterizeImage(src, { mime: MEDIA_PNG_MIME });
}

/** PNG data URL 去掉前缀后的 base64 正文。 */
export function base64OfDataUrl(dataUrl: string): string {
  const mark = dataUrl.indexOf(DATA_URL_BASE64_MARK);
  return mark < 0 ? dataUrl : dataUrl.slice(mark + DATA_URL_BASE64_MARK.length);
}

/** Blob → base64 正文（编辑器导出的 PNG 交给 `media_write_image`）。 */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === "string"
        ? resolve(base64OfDataUrl(reader.result))
        : reject(new Error("blob read failed"));
    reader.onerror = () => reject(reader.error ?? new Error("blob read failed"));
    reader.readAsDataURL(blob);
  });
}

/** data URL → Blob（不经 fetch，避免 CSP 对 data: 的 connect-src 限制）。 */
export function dataUrlToBlob(dataUrl: string): Blob {
  const mark = dataUrl.indexOf(DATA_URL_BASE64_MARK);
  const mime = dataUrl.slice(dataUrl.indexOf(":") + 1, mark);
  const binary = atob(dataUrl.slice(mark + DATA_URL_BASE64_MARK.length));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}
