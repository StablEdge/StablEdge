// 品牌图片的格式校验与 data URL 嵌入：生成物只嵌 data URL，不复制文件、不多出资源路径。
import fs from "node:fs";
import path from "node:path";

import { MAX_IMAGE_BYTES } from "./constants.mjs";

const MIME_BY_EXTENSION = Object.freeze({
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
});
const BMP_MAGIC = "BM";
const BMP_WIDTH_OFFSET = 18;
const BMP_HEIGHT_OFFSET = 22;
const BMP_MIN_HEADER = 26;
const ICO_HEADER_BYTES = 6;
const ICO_TYPE_OFFSET = 2;
const ICO_COUNT_OFFSET = 4;
const ICO_TYPE_ICON = 1;
const KIB = 1024;

/** 读一张要嵌进生成物的图片；超过上限抛错。 */
export function readImageBytes(file, where) {
  const bytes = fs.readFileSync(file);
  if (bytes.length > MAX_IMAGE_BYTES) {
    throw new Error(
      `${where}：图片 ${Math.ceil(bytes.length / KIB)}KB，超过上限 ${MAX_IMAGE_BYTES / KIB}KB`,
    );
  }
  return bytes;
}

/** 图片文件 → data URL；只接受 png / svg / jpg / webp。 */
export function imageDataUrl(file, where) {
  const mime = MIME_BY_EXTENSION[path.extname(file).toLowerCase()];
  if (!mime) {
    const accepted = Object.keys(MIME_BY_EXTENSION).join(" / ");
    throw new Error(`${where}：只接受 ${accepted}（${path.basename(file)}）`);
  }
  return `data:${mime};base64,${readImageBytes(file, where).toString("base64")}`;
}

/** BMP 文件头 → { width, height }；不是 BMP 返回 null。高度取绝对值（自上而下存储时为负）。 */
export function bmpSize(bytes) {
  if (bytes.length < BMP_MIN_HEADER || bytes.toString("latin1", 0, 2) !== BMP_MAGIC) return null;
  return {
    width: bytes.readInt32LE(BMP_WIDTH_OFFSET),
    height: Math.abs(bytes.readInt32LE(BMP_HEIGHT_OFFSET)),
  };
}

/** ICO 文件头：保留字 0、类型 1、图像数 > 0。 */
export function isIco(bytes) {
  return (
    bytes.length >= ICO_HEADER_BYTES &&
    bytes.readUInt16LE(0) === 0 &&
    bytes.readUInt16LE(ICO_TYPE_OFFSET) === ICO_TYPE_ICON &&
    bytes.readUInt16LE(ICO_COUNT_OFFSET) > 0
  );
}
