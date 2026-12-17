/**
 * 工具栏「插入图片」：选文件 → 校验类型和大小 → 读字节和原始尺寸 → 按活动格算锚点 → 发一个 xlsx_insert_image。
 * 字节直接交给 worker（media_base64），不经过 Rust 读路径；Agent 用本机路径插图走宿主（xlsx_image_source.rs）。
 * 类型和大小与 worker（office-worker/xlsx-image-insert.mjs）同口径，worker 还会再按文件头核一次。
 */
import type { XlsxGridAxes, XlsxInsertImageOp } from "./gridBridge";
import { insertImageAnchor } from "./objectAnchor";

export const XLSX_OP_INSERT_IMAGE = "xlsx_insert_image";
/** 单张图片上限 20 MB（和 worker、Rust 一致）。 */
export const XLSX_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
export const XLSX_IMAGE_MAX_MB = XLSX_IMAGE_MAX_BYTES / (1024 * 1024);
/** 扩展名 → mime；File.type 为空时按扩展名认（Windows 上 bmp / webp 有时没有 type）。 */
const IMAGE_EXT_MIME: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  bmp: "image/bmp",
  webp: "image/webp",
};
const IMAGE_MIMES: ReadonlySet<string> = new Set(Object.values(IMAGE_EXT_MIME));
/** 文件选择框的 accept：mime 和扩展名都写上。 */
export const XLSX_IMAGE_ACCEPT = [
  ...IMAGE_MIMES,
  ...Object.keys(IMAGE_EXT_MIME).map((ext) => `.${ext}`),
].join(",");
/** btoa 一次处理的字节数（String.fromCharCode 的参数个数有上限）。 */
const BASE64_CHUNK = 0x8000;

export type XlsxImageFileCheck =
  | { ok: true; mime: string }
  | { ok: false; reason: "type" | "size" };

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/** 文件名去掉扩展名，作为图片名（和语言无关；没有就让 worker 给默认名）。 */
export function imageNameOf(fileName: string): string | undefined {
  const dot = fileName.lastIndexOf(".");
  const base = (dot > 0 ? fileName.slice(0, dot) : fileName).trim();
  return base || undefined;
}

export function checkImageFile(file: {
  name: string;
  type: string;
  size: number;
}): XlsxImageFileCheck {
  const type = file.type.toLowerCase();
  const mime = IMAGE_MIMES.has(type) ? type : IMAGE_EXT_MIME[extensionOf(file.name)];
  if (!mime) return { ok: false, reason: "type" };
  if (file.size > XLSX_IMAGE_MAX_BYTES) return { ok: false, reason: "size" };
  return { ok: true, mime };
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + BASE64_CHUNK));
  }
  return btoa(binary);
}

export type XlsxInsertImageInput = {
  sheetId: string;
  /** 活动格（0 基），图片左上角贴在它的左上角。 */
  active: { r: number; c: number };
  /** 图片原始尺寸（像素）。 */
  natural: { w: number; h: number };
  /** 可视区大小（100% 缩放下的逻辑像素），图片超过时等比缩小。 */
  maxPx: { w: number; h: number };
  axes: XlsxGridAxes;
  mediaBase64: string;
  mime: string;
  name?: string;
};

export function insertImageOp(input: XlsxInsertImageInput): XlsxInsertImageOp {
  const { axes, active } = input;
  const anchor = insertImageAnchor(
    { row: active.r, col: active.c },
    input.natural,
    input.maxPx,
    axes.cols,
    axes.rows,
  );
  return {
    kind: XLSX_OP_INSERT_IMAGE,
    sheet_id: input.sheetId,
    anchor,
    media_base64: input.mediaBase64,
    mime: input.mime,
    ...(input.name ? { name: input.name } : {}),
  };
}
