/**
 * 表 XML 的访问接口（设计附录 A.1b、A.8「11-19 15:4x」）：XlsxXmlSource、RowIndexBuilder、
 * resolveSheetSource、ensureSheetSource / sheetSource。
 *
 * - resolveSheetSource（async）：不超过 SHEET_XML_MAX_BYTES 的表整条读进内存；超过的经 zip.readStream
 *   交批 4 的 spillSheetSource 落盘，边写边用 RowIndexBuilder 建行索引。
 * - ensureSheetSource：worker 方法入口（layout / readBlocks / query / edit）先 await 它，source 缓存在
 *   session.derived.sources；之后的同步代码（sheetData / readRange / query kind / op）用 sheetSource 取。
 *   没 ensure 就取，抛普通 Error（是调用方漏了，不是用户能处理的错）。
 * - 作废：replacePart 改到这张表、原地换底稿（onRebase）、closeSession 时由 xlsx-session-core.mjs 调
 *   dropSheetSource / dropAllSheetSources，顺带 source.close?.()（落盘文件在这一步删）。
 */

import { SHEET_XML_MAX_BYTES } from "./xlsx-session-constants.mjs";
import { readPart, sheetSourceSlots } from "./xlsx-session-core.mjs";
import { sessionSheet } from "./xlsx-session-sheet.mjs";
import * as spill from "./xlsx-spill.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";

/** 行起始标记 `<row` 后面必须是空白或 `>`，排除 `<rows…` 之类。 */
const ROW_TAG = Buffer.from("<row");
const ROW_TAG_FOLLOWERS = new Set([0x20, 0x09, 0x0a, 0x0d, 0x3e]);
const INITIAL_INDEX_CAPACITY = 1024;
/** 行索引用 Uint32 记字节偏移，能记的最大偏移（约 4 GiB）；超过的表由 spillSheetSource 先拒掉。 */
export const ROW_INDEX_MAX_OFFSET = 2 ** 32 - 1;

/**
 * @typedef {object} XlsxXmlSource
 * @property {number} byteLength
 * @property {(start: number, end: number) => Buffer} slice
 * @property {() => void} [close]          落盘版删文件；内存版没有
 * @property {Uint32Array} [rowOffsets]    落盘时边解压边建好的行起点（内存版按需再建）
 */

/** 内存里的整块 XML 当作 source。 */
export function bufferSource(buffer) {
  return { byteLength: buffer.length, slice: (start, end) => buffer.subarray(start, end) };
}

/**
 * 边读边记每个 `<row` 的字节偏移；输入可以分块，跨块的标记也能认出。
 * 偏移存 Uint32Array，上限 ROW_INDEX_MAX_OFFSET（2^32 − 1）；超过时抛 OFFICE_XLSX_TOO_LARGE。
 */
export class RowIndexBuilder {
  constructor() {
    this.offsets = new Uint32Array(INITIAL_INDEX_CAPACITY);
    this.count = 0;
    /** 上一块末尾不足一个完整标记的字节，和下一块拼起来再找。 */
    this.carry = Buffer.alloc(0);
    this.carryOffset = 0;
    /** 作回调传出去时不丢 this（spillSheetSource 的 onChunk）。 */
    this.push = this.push.bind(this);
  }

  /** @param {Uint8Array} chunk  @param {number} offset  chunk 在整份 XML 里的起点 */
  push(chunk, offset) {
    const data = this.carry.length ? Buffer.concat([this.carry, chunk]) : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.length);
    const base = this.carry.length ? this.carryOffset : offset;
    let at = data.indexOf(ROW_TAG);
    let scanned = 0;
    while (at !== -1 && at + ROW_TAG.length < data.length) {
      if (ROW_TAG_FOLLOWERS.has(data[at + ROW_TAG.length])) this.add(base + at);
      scanned = at + 1;
      at = data.indexOf(ROW_TAG, at + 1);
    }
    const keep = at === -1 ? Math.min(ROW_TAG.length, data.length - scanned) : data.length - at;
    this.carry = Buffer.from(data.subarray(data.length - keep));
    this.carryOffset = base + data.length - keep;
  }

  /** @returns {Uint32Array} 每行起点的字节偏移，按出现顺序 */
  finish() {
    this.carry = Buffer.alloc(0);
    return this.offsets.slice(0, this.count);
  }

  add(position) {
    if (position > ROW_INDEX_MAX_OFFSET) {
      throw new OfficeWorkerError(OFFICE_WORKER_ERROR.XLSX_TOO_LARGE, `row offset ${position} exceeds the row index limit`);
    }
    if (this.count === this.offsets.length) {
      const grown = new Uint32Array(this.offsets.length * 2);
      grown.set(this.offsets);
      this.offsets = grown;
    }
    this.offsets[this.count++] = position;
  }
}

/**
 * 取一张表 XML 的 source。entry 是 ZipEntry（或至少有 name、uncompressedSize）。
 * 覆盖表里有这张表（草稿或保存后替换）时用覆盖内容，不落盘。
 * @returns {Promise<XlsxXmlSource>}
 */
export async function resolveSheetSource(session, entry) {
  if (!session.parts.has(entry.name) && entry.uncompressedSize > SHEET_XML_MAX_BYTES) {
    return spillLargeSheet(session, entry);
  }
  const data = readPart(session, entry.name);
  if (!data) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.SHEET_NOT_FOUND, `${entry.name} missing`);
  return bufferSource(data);
}

async function spillLargeSheet(session, entry) {
  // 命名空间导入：批 4 的 spillSheetSource 合入前这里报 TOO_LARGE，不让整个 worker 因缺导出起不来
  if (typeof spill.spillSheetSource !== "function") {
    throw new OfficeWorkerError(
      OFFICE_WORKER_ERROR.XLSX_TOO_LARGE,
      `${entry.name} is ${entry.uncompressedSize} bytes after decompression (limit ${SHEET_XML_MAX_BYTES}, spill unavailable)`,
    );
  }
  const rows = new RowIndexBuilder();
  const source = await spill.spillSheetSource(session, entry, session.zip.readStream(entry.name), { onChunk: rows.push });
  source.rowOffsets = rows.finish();
  return source;
}

/**
 * 方法入口调用：保证这张表的 source 已就绪并缓存。并发调用同一张表只读一次。
 * 加载期间缓存被作废（replacePart / 换底稿）就丢掉这份、按新内容重来；会话被关报 OFFICE_XLSX_SESSION_GONE。
 * @returns {Promise<XlsxXmlSource>}
 */
export async function ensureSheetSource(session, sheetId) {
  const slots = sheetSourceSlots(session);
  const slot = slots.get(sheetId);
  if (slot?.source) return slot.source;
  if (slot?.loading) {
    await slot.loading.catch(() => {});
    return ensureSheetSource(session, sheetId);
  }
  const sheet = sessionSheet(session, sheetId);
  const entry = session.zip?.entries.get(sheet.path) ?? { name: sheet.path, uncompressedSize: 0 };
  const loading = resolveSheetSource(session, entry);
  const mine = { loading };
  slots.set(sheetId, mine);
  let source;
  try {
    source = await loading;
  } catch (error) {
    if (slots.get(sheetId) === mine) slots.delete(sheetId);
    throw error;
  }
  if (session.closed) {
    source.close?.();
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.XLSX_SESSION_GONE, `xlsx session ${session.id} closed while loading ${sheetId}`);
  }
  if (slots.get(sheetId) !== mine) {
    source.close?.();
    return ensureSheetSource(session, sheetId);
  }
  slots.set(sheetId, { source });
  if (source.rowOffsets) session.derived.rowIndex.set(sheetId, source.rowOffsets);
  return source;
}

/** 方法入口一次 ensure 多张表（query 查全簿、edit 跨表）；sheetIds 去重后按顺序串行加载。 */
export async function ensureSheetSources(session, sheetIds) {
  for (const sheetId of new Set(sheetIds)) await ensureSheetSource(session, sheetId);
}

/** 同步取已 ensure 的 source。漏了 ensure 抛普通 Error。 */
export function sheetSource(session, sheetId) {
  const source = sheetSourceSlots(session).get(sheetId)?.source;
  if (!source) throw new Error(`xlsx sheet source ${sheetId} used before ensureSheetSource`);
  return source;
}
