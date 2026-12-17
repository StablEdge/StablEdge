/**
 * 按需读 zip（设计附录 A.1b，归批 1）：打开时只解析中央目录，条目用到时才解压。
 * zip64 扩展字段已解析，大小和偏移是真实值。写端是批 2 的 zip-write.mjs（未改条目用 readBytes 原样拷贝）。
 *
 * - read(name)：同步整条解压，给小部件和不超过 SHEET_XML_MAX_BYTES 的表用。
 * - readStream(name)：异步逐块解压，给超限要落盘的表用（批 4 spillSheetSource，A.8「11-19 15:4x」）。
 *   每次调用自己开一个文件句柄，和 reader 的同步句柄互不影响；reader.close() 不打断已开的流。
 * 结构损坏、CRC 或长度和目录记录不符，一律抛 OFFICE_XLSX_ZIP_CORRUPT。目录解析在 zip-read-directory.mjs。
 */

import fs from "node:fs";
import { Readable } from "node:stream";
import zlib from "node:zlib";

import { corrupt, crc32Update, readCentralDirectory, readExact, verifyEntry } from "./zip-read-directory.mjs";
import { OfficeWorkerError } from "./worker-errors.mjs";

const SIG_LOCAL = 0x04034b50;
const LOCAL_FIXED = 30;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;
const FLAG_ENCRYPTED = 0x0001;
/** readStream 的单块大小：读压缩数据和 inflate 输出都按它切（A.8 约定单块 ≤ 1 MiB）。 */
const STREAM_CHUNK_BYTES = 256 * 1024;

/**
 * @typedef {object} ZipEntry
 * @property {string} name
 * @property {number} method            0 = stored，8 = deflate
 * @property {number} flags
 * @property {number} crc32
 * @property {number} compressedSize
 * @property {number} uncompressedSize
 * @property {number} localHeaderOffset
 * @property {Buffer} centralRecord     中央目录里这一条的原始字节
 */

/**
 * @typedef {object} ZipReader
 * @property {Map<string, ZipEntry>} entries    保持中央目录原顺序
 * @property {(name: string) => Buffer} read     解压后的字节；条目不存在时抛普通 Error
 * @property {(name: string) => AsyncIterable<Buffer>} readStream
 *   逐块解压，每块 ≤ STREAM_CHUNK_BYTES。拉取式：消费方不取就不往下读盘。
 *   提前 break / return() 会销毁解压流并关句柄。CRC / 长度不符在最后一块之后抛 OFFICE_XLSX_ZIP_CORRUPT
 *   （解压结果比记录长则当场抛），已吐出的块要作废。条目不存在时调用当场抛普通 Error。
 * @property {(offset: number, length: number) => Buffer} readBytes   文件原始字节
 * @property {() => void} close                  重复调用无害
 */

/** 只认 stored / deflate，不认加密条目（xlsx 加密是外层 OLE，不走这里）。 */
function checkReadable(entry) {
  if (entry.flags & FLAG_ENCRYPTED) throw corrupt(entry.name, "encrypted entry");
  if (entry.method !== METHOD_STORED && entry.method !== METHOD_DEFLATE) {
    throw corrupt(entry.name, `unsupported compression method ${entry.method}`);
  }
}

/**
 * @param {string} path
 * @returns {ZipReader}
 */
export function openZip(path) {
  const fd = fs.openSync(path, "r");
  try {
    const { size } = fs.fstatSync(fd);
    return createReader(path, fd, size, readCentralDirectory(fd, size, path));
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

function createReader(path, fd, size, entries) {
  let closed = false;
  /** 条目名 → 压缩数据起点（读过本地头之后缓存）。 */
  const dataStarts = new Map();
  const entryOf = (name) => {
    const entry = entries.get(name);
    if (!entry) throw new Error(`zip-read: no entry ${name} in ${path}`);
    checkReadable(entry);
    return entry;
  };
  const dataStart = (entry) => {
    const cached = dataStarts.get(entry.name);
    if (cached !== undefined) return cached;
    const head = readExact(fd, entry.localHeaderOffset, LOCAL_FIXED, entry.name);
    if (head.readUInt32LE(0) !== SIG_LOCAL) throw corrupt(entry.name, "bad local header");
    const start = entry.localHeaderOffset + LOCAL_FIXED + head.readUInt16LE(26) + head.readUInt16LE(28);
    if (start + entry.compressedSize > size) throw corrupt(entry.name, "data past end of file");
    dataStarts.set(entry.name, start);
    return start;
  };
  return {
    entries,
    readBytes: (offset, length) => readExact(fd, offset, length, path),
    read(name) {
      const entry = entryOf(name);
      const raw = readExact(fd, dataStart(entry), entry.compressedSize, name);
      const data = entry.method === METHOD_DEFLATE ? inflateWhole(raw, name) : raw;
      verifyEntry(entry, data.length, crc32Update(0, data));
      return data;
    },
    readStream(name) {
      const entry = entryOf(name);
      return streamEntry(path, entry, dataStart(entry));
    },
    close() {
      if (closed) return;
      closed = true;
      fs.closeSync(fd);
    },
  };
}

function inflateWhole(raw, name) {
  try {
    return zlib.inflateRawSync(raw);
  } catch (error) {
    throw corrupt(name, `inflate failed: ${error?.message ?? error}`);
  }
}

/** 一个条目的解压流：自开句柄，边吐边算 CRC，结束后核对长度和 CRC。 */
async function* streamEntry(path, entry, start) {
  const handle = await fs.promises.open(path, "r");
  let length = 0;
  let crc = 0;
  try {
    for await (const chunk of decodedChunks(handle, entry, start)) {
      length += chunk.length;
      if (length > entry.uncompressedSize) throw corrupt(entry.name, `inflates past ${entry.uncompressedSize} bytes`);
      crc = crc32Update(crc, chunk);
      yield chunk;
    }
  } finally {
    await handle.close();
  }
  verifyEntry(entry, length, crc);
}

/** 解压后的分块。deflate 走 zlib 流：消费方不取，inflate 输出缓冲满了就停，源也跟着停读。 */
async function* decodedChunks(handle, entry, start) {
  if (entry.method === METHOD_STORED) {
    yield* rawChunks(handle, entry, start);
    return;
  }
  const source = Readable.from(rawChunks(handle, entry, start), {
    objectMode: false,
    highWaterMark: STREAM_CHUNK_BYTES,
  });
  const inflate = zlib.createInflateRaw({ chunkSize: STREAM_CHUNK_BYTES });
  source.on("error", (error) => inflate.destroy(error));
  source.pipe(inflate);
  try {
    for await (const chunk of inflate) yield chunk;
  } catch (error) {
    if (error instanceof OfficeWorkerError) throw error;
    throw corrupt(entry.name, `inflate failed: ${error?.message ?? error}`);
  } finally {
    inflate.destroy();
    source.destroy();
    // 源完全停下之后才能关句柄，否则正在进行的 read 会撞上已关的句柄
    await waitClosed(source);
  }
}

/** 压缩数据分块（异步，用调用方的句柄）。 */
async function* rawChunks(handle, entry, start) {
  let done = 0;
  while (done < entry.compressedSize) {
    const want = Math.min(STREAM_CHUNK_BYTES, entry.compressedSize - done);
    const buffer = Buffer.allocUnsafe(want);
    const { bytesRead } = await handle.read(buffer, 0, want, start + done);
    if (bytesRead === 0) throw corrupt(entry.name, `truncated at byte ${start + done}`);
    done += bytesRead;
    yield bytesRead === want ? buffer : buffer.subarray(0, bytesRead);
  }
}

function waitClosed(stream) {
  return stream.closed ? Promise.resolve() : new Promise((resolve) => stream.once("close", resolve));
}
