/**
 * 超大工作表落盘：解压后的表 XML 太大、放不进内存时，边解压边写到会话临时目录的 spill/ 子目录，
 * 再以文件为底提供批 1 约定的 XlsxXmlSource { byteLength, slice(start, end) -> Buffer }（设计附录 A.1b）。
 * 什么时候落盘由批 1 的 resolveSheetSource 决定（超过 SHEET_XML_MAX_BYTES 且不在覆盖表里），它调本文件的
 * spillSheetSource(session, entry, zip.readStream(name))；上限、空间不够和写满磁盘报什么错在这里定（A.8「11-19 15:4x」）。
 * 临时目录由 Rust 开会话时传入（存储域 office-xlsx-tmp），本进程第一次调 ensure_xlsx_tmp_dir 时整目录清掉上个进程的残留；
 * 调用方丢掉缓存的 source（缓存作废、会话关闭）时调用 close() 删掉自己的文件。
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";

export const SPILL_SUBDIR = "spill";
export const SPILL_FILE_EXT = ".xml";
/** 落盘前要求剩余空间至少是表 XML 大小的这么多倍（留给保存时的临时输出）。 */
export const SPILL_FREE_SPACE_FACTOR = 2;
/** 写盘时攒到这么大再写一次，减少系统调用。 */
export const SPILL_WRITE_BUFFER_BYTES = 8 * 1024 * 1024;
/** 落盘上限：行索引（RowIndexBuilder）用 Uint32 记字节偏移，超过 4 GiB 就记不下。 */
export const SPILL_MAX_BYTES = 2 ** 32 - 1;
/** 系统报「磁盘写满」的错误码。 */
const DISK_FULL_CODES = new Set(["ENOSPC", "EDQUOT"]);
const HASH_ALGORITHM = "sha256";
const HASH_PREFIX_CHARS = 24;

/**
 * 落盘文件路径：tmpDir/spill/<会话 id>-<条目名哈希>.xml。条目名只进哈希、不进路径，避免 zip 里的怪名字穿出目录。
 * sessionId 只允许字母数字、下划线和连字符。
 */
export function spillFilePath(tmpDir, sessionId, entryName) {
  const sid = String(sessionId ?? "");
  if (!/^[\w-]+$/.test(sid)) throw new TypeError("spill: bad session id");
  if (!tmpDir) throw new TypeError("spill: missing tmpDir");
  const digest = createHash(HASH_ALGORITHM).update(String(entryName)).digest("hex").slice(0, HASH_PREFIX_CHARS);
  return path.join(tmpDir, SPILL_SUBDIR, `${sid}-${digest}${SPILL_FILE_EXT}`);
}

/** dir 所在磁盘的可用字节数；拿不到（老版本 Node、权限）时返回 null，调用方按「不确定」处理。 */
export function freeBytes(dir) {
  try {
    const stat = fs.statfsSync(dir);
    return Number(stat.bavail) * Number(stat.bsize);
  } catch {
    return null;
  }
}

/** 是否有空间落盘 bytes 字节；空间未知时返回 true（写的过程中真写满了会抛 ENOSPC，由调用方转错误码）。 */
export function hasRoomFor(dir, bytes) {
  const free = freeBytes(dir);
  return free === null || free >= bytes * SPILL_FREE_SPACE_FACTOR;
}

/**
 * 把分块输入（AsyncIterable<Uint8Array>，通常是 zip 条目的解压流）写到 filePath。
 * onChunk(chunk, offset) 每块回调一次（给 RowIndexBuilder.push 边写边建行索引）。
 * 失败时删掉写了一半的文件再抛出。返回写入的总字节数。
 */
export async function spillChunks(chunks, filePath, onChunk) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const fd = fs.openSync(filePath, "w");
  let offset = 0;
  let pending = [];
  let pendingBytes = 0;
  const flush = () => {
    if (pendingBytes === 0) return;
    const block = Buffer.concat(pending, pendingBytes);
    let written = 0;
    while (written < block.length) written += fs.writeSync(fd, block, written, block.length - written);
    pending = [];
    pendingBytes = 0;
  };
  try {
    for await (const raw of chunks) {
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      if (chunk.length === 0) continue;
      onChunk?.(chunk, offset);
      offset += chunk.length;
      pending.push(chunk);
      pendingBytes += chunk.length;
      if (pendingBytes >= SPILL_WRITE_BUFFER_BYTES) flush();
    }
    flush();
    fs.fsyncSync(fd);
  } catch (error) {
    fs.closeSync(fd);
    fs.rmSync(filePath, { force: true });
    throw error;
  }
  fs.closeSync(fd);
  return offset;
}

/**
 * 以落盘文件为底的 XlsxXmlSource。slice 同步读，越界部分截掉（和 Buffer.subarray 的口径一致）。
 * close() 关句柄并删文件，可重复调用。
 */
export function openFileSource(filePath) {
  const fd = fs.openSync(filePath, "r");
  const byteLength = fs.fstatSync(fd).size;
  let closed = false;
  return {
    byteLength,
    filePath,
    slice(start, end = byteLength) {
      if (closed) throw new Error("spill: source is closed");
      const from = Math.max(0, Math.min(byteLength, Math.trunc(start)));
      const to = Math.max(from, Math.min(byteLength, Math.trunc(end)));
      const out = Buffer.allocUnsafe(to - from);
      let read = 0;
      while (read < out.length) {
        const n = fs.readSync(fd, out, read, out.length - read, from + read);
        if (n === 0) break;
        read += n;
      }
      return read === out.length ? out : out.subarray(0, read);
    },
    close() {
      if (closed) return;
      closed = true;
      fs.closeSync(fd);
      fs.rmSync(filePath, { force: true });
    },
  };
}

/** 落盘并打开：spillChunks + openFileSource 的组合。 */
export async function spillToSource({ tmpDir, sessionId, entryName, chunks, onChunk }) {
  const filePath = spillFilePath(tmpDir, sessionId, entryName);
  await spillChunks(chunks, filePath, onChunk);
  return openFileSource(filePath);
}

function tooLarge(message) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.XLSX_TOO_LARGE, message);
}

/**
 * resolveSheetSource 超限分支的落盘实现：把 entry 的解压流 chunks（zip.readStream(entry.name)）写到会话临时目录，
 * 返回以文件为底、带 close() 的 XlsxXmlSource。缓存作废或会话关闭时调用方要调 source.close?.() 删文件。
 * - 超过 SPILL_MAX_BYTES、没有 tmpDir、剩余空间不够、写的过程中磁盘写满：报 OFFICE_XLSX_TOO_LARGE（message 写明原因）。
 * - 解压流本身的错（CRC、长度）原样抛出；任何失败都不留半截文件。
 * - 写盘期间会话被关了：删掉刚写的文件，报 OFFICE_XLSX_SESSION_GONE。
 * @param {{ id: string, tmpDir?: string, closed?: boolean }} session
 * @param {{ name: string, uncompressedSize: number }} entry
 * @param {AsyncIterable<Uint8Array>} chunks
 * @param {{ onChunk?: (chunk: Buffer, offset: number) => void }} [options]
 */
export async function spillSheetSource(session, entry, chunks, { onChunk } = {}) {
  const size = entry.uncompressedSize;
  if (size > SPILL_MAX_BYTES) {
    throw tooLarge(`${entry.name} is ${size} bytes after decompression (limit ${SPILL_MAX_BYTES} even on disk)`);
  }
  if (!session.tmpDir) throw tooLarge(`${entry.name} is ${size} bytes and the session has no temp directory to spill to`);
  const spillDir = path.join(session.tmpDir, SPILL_SUBDIR);
  fs.mkdirSync(spillDir, { recursive: true });
  if (!hasRoomFor(spillDir, size)) {
    throw tooLarge(`${entry.name} is ${size} bytes and the temp disk has less than ${SPILL_FREE_SPACE_FACTOR}x that free`);
  }
  let source;
  try {
    source = await spillToSource({ tmpDir: session.tmpDir, sessionId: session.id, entryName: entry.name, chunks, onChunk });
  } catch (error) {
    if (DISK_FULL_CODES.has(error?.code)) throw tooLarge(`${entry.name}: temp disk filled up while spilling (${error.code})`);
    throw error;
  }
  if (session.closed) {
    source.close();
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.XLSX_SESSION_GONE, `xlsx session ${session.id} closed while spilling`);
  }
  return source;
}
