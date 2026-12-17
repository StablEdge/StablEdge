/**
 * query kind "media"（设计附录 A.1b / A.5，批 1）：按 mediaId（包内路径，如 xl/media/image3.png）取图片字节。
 * 浮动图片和单元格内图片共用这一条通道；前端按 LRU 缓存（上限 64 MB），卸载时释放。
 *
 * media { mediaId } → { mediaId, mime, base64, byteSize, tooLarge }
 * - mime 先按文件头魔数判定（扩展名和内容不一致很常见），认不出再看扩展名，都不行给 application/octet-stream；
 *   EMF / WMF / TIFF 等浏览器画不了的照实给 mime，前端据此画占位框。
 * - 超过 MAX_MEDIA_BYTES 不下发字节（tooLarge = true，base64 为空串），前端画占位，免得一张图撑爆 IPC。
 * - 读的是会话里的当前部件（含批 4 插入、替换过的图片），不读磁盘上的路径。
 */

import { sniffImageMime } from "./docx-images.mjs";
import { readPart } from "./xlsx-session-core.mjs";
import { registerQueryKind } from "./xlsx-session-query.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";

/** 单张图片下发上限（字节，解压后）。 */
export const MAX_MEDIA_BYTES = 16 * 1024 * 1024;
const FALLBACK_MIME = "application/octet-stream";
const EXTENSION_MIME = Object.freeze({
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  jpe: "image/jpeg",
  gif: "image/gif",
  bmp: "image/bmp",
  webp: "image/webp",
  svg: "image/svg+xml",
  tif: "image/tiff",
  tiff: "image/tiff",
  emf: "image/x-emf",
  wmf: "image/x-wmf",
});

function invalid(message) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, message);
}

function mimeOf(path, bytes) {
  const sniffed = sniffImageMime(bytes);
  if (sniffed) return sniffed;
  const ext = String(path).split(".").pop()?.toLowerCase() ?? "";
  return EXTENSION_MIME[ext] ?? FALLBACK_MIME;
}

export function readMedia(session, query) {
  const mediaId = typeof query?.mediaId === "string" ? query.mediaId : "";
  // 包内路径：不带前导斜杠、不带 ..（rels 解析出的路径已经规范化过）
  if (!mediaId || mediaId.startsWith("/") || mediaId.split("/").includes("..")) {
    throw invalid(`media: bad mediaId ${JSON.stringify(mediaId)}`);
  }
  const bytes = readPart(session, mediaId);
  if (bytes === null) throw invalid(`media: no part ${mediaId}`);
  const mime = mimeOf(mediaId, bytes);
  const byteSize = bytes.length;
  if (byteSize > MAX_MEDIA_BYTES) return { mediaId, mime, base64: "", byteSize, tooLarge: true };
  return { mediaId, mime, base64: Buffer.from(bytes).toString("base64"), byteSize, tooLarge: false };
}

registerQueryKind("media", readMedia);
