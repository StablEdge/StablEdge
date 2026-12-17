/**
 * zip-read.mjs 的底层（归批 1）：读满字节、找中央目录（含 zip64）、解析条目、增量 CRC、校验。
 * 只给 zip-read.mjs 用；其他模块经 openZip 拿 ZipReader。
 */

import fs from "node:fs";
import zlib from "node:zlib";

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";

const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const CENTRAL_FIXED = 46;
const EOCD_FIXED = 22;
const EOCD_MAX_COMMENT = 0xffff;
const ZIP64_LOCATOR_SIZE = 20;
const ZIP64_EOCD_FIXED = 56;
const ZIP64_EXTRA_ID = 0x0001;
const U16_MAX = 0xffff;
const U32_MAX = 0xffffffff;
const U32_SPAN = 0x100000000;
const CRC_POLY = 0xedb88320;
const BYTE_VALUES = 256;
const BITS_PER_BYTE = 8;
const ZIP64_FIELDS = Object.freeze(["uncompressedSize", "compressedSize", "localHeaderOffset"]);

export function corrupt(what, detail) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.XLSX_ZIP_CORRUPT, `zip-read: ${detail} (${what})`);
}

function readU64(buffer, at) {
  return buffer.readUInt32LE(at) + buffer.readUInt32LE(at + 4) * U32_SPAN;
}

/** 从 fd 读满 length 字节；文件比记录短抛 ZIP_CORRUPT。 */
export function readExact(fd, offset, length, what) {
  const buffer = Buffer.allocUnsafe(length);
  let done = 0;
  while (done < length) {
    const n = fs.readSync(fd, buffer, done, length - done, offset + done);
    if (n === 0) throw corrupt(what, `truncated at byte ${offset + done}`);
    done += n;
  }
  return buffer;
}

let crcTable = null;
/** 增量 CRC-32：优先用 zlib.crc32（Node 22.2+），老版本退回查表。crc 传上一次的结果，首次传 0。 */
export function crc32Update(crc, chunk) {
  if (typeof zlib.crc32 === "function") return zlib.crc32(chunk, crc);
  if (!crcTable) {
    crcTable = new Uint32Array(BYTE_VALUES);
    for (let n = 0; n < BYTE_VALUES; n += 1) {
      let c = n;
      for (let k = 0; k < BITS_PER_BYTE; k += 1) c = c & 1 ? CRC_POLY ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = (crc ^ U32_MAX) >>> 0;
  for (let i = 0; i < chunk.length; i += 1) c = crcTable[(c ^ chunk[i]) & 0xff] ^ (c >>> BITS_PER_BYTE);
  return (c ^ U32_MAX) >>> 0;
}

/** 解压结果和目录记录比对：长度、CRC 任一不符抛 ZIP_CORRUPT。 */
export function verifyEntry(entry, length, crc) {
  if (length !== entry.uncompressedSize) {
    throw corrupt(entry.name, `inflated to ${length} bytes, directory says ${entry.uncompressedSize}`);
  }
  if (crc !== entry.crc32) throw corrupt(entry.name, "CRC mismatch");
}

/** 找中央目录：先找文件尾的 EOCD，有 zip64 定位记录就改读 zip64 EOCD。 */
function locateCentral(fd, size, path) {
  const tailLength = Math.min(size, EOCD_FIXED + EOCD_MAX_COMMENT + ZIP64_LOCATOR_SIZE);
  const tail = readExact(fd, size - tailLength, tailLength, path);
  let end = -1;
  for (let at = tail.length - EOCD_FIXED; at >= 0; at -= 1) {
    if (tail.readUInt32LE(at) === SIG_EOCD) {
      end = at;
      break;
    }
  }
  if (end < 0) throw corrupt(path, "no end of central directory");
  let count = tail.readUInt16LE(end + 10);
  let length = tail.readUInt32LE(end + 12);
  let start = tail.readUInt32LE(end + 16);
  const locator = end - ZIP64_LOCATOR_SIZE;
  if (locator >= 0 && tail.readUInt32LE(locator) === SIG_ZIP64_LOCATOR) {
    const record = readExact(fd, readU64(tail, locator + 8), ZIP64_EOCD_FIXED, path);
    if (record.readUInt32LE(0) !== SIG_ZIP64_EOCD) throw corrupt(path, "bad zip64 end record");
    count = readU64(record, 32);
    length = readU64(record, 40);
    start = readU64(record, 48);
  } else if (count === U16_MAX || length === U32_MAX || start === U32_MAX) {
    throw corrupt(path, "zip64 sizes without zip64 locator");
  }
  if (start + length > size) throw corrupt(path, "central directory past end of file");
  return { count, start, length };
}

/** zip64 扩展字段：只替换目录里写成 0xFFFFFFFF 的那几项，顺序固定。 */
function applyZip64(entry, extra) {
  let at = 0;
  while (at + 4 <= extra.length) {
    const id = extra.readUInt16LE(at);
    const size = extra.readUInt16LE(at + 2);
    if (id === ZIP64_EXTRA_ID) {
      let field = at + 4;
      for (const key of ZIP64_FIELDS) {
        if (entry[key] !== U32_MAX) continue;
        if (field + 8 > at + 4 + size) throw corrupt(entry.name, "short zip64 extra field");
        entry[key] = readU64(extra, field);
        field += 8;
      }
    }
    at += 4 + size;
  }
}

function parseCentral(directory, count, path) {
  const entries = new Map();
  let at = 0;
  for (let i = 0; i < count; i += 1) {
    if (at + CENTRAL_FIXED > directory.length || directory.readUInt32LE(at) !== SIG_CENTRAL) {
      throw corrupt(path, `bad central record #${i}`);
    }
    const nameLength = directory.readUInt16LE(at + 28);
    const extraLength = directory.readUInt16LE(at + 30);
    const commentLength = directory.readUInt16LE(at + 32);
    const length = CENTRAL_FIXED + nameLength + extraLength + commentLength;
    if (at + length > directory.length) throw corrupt(path, `central record #${i} overruns directory`);
    const nameEnd = at + CENTRAL_FIXED + nameLength;
    const entry = {
      name: directory.toString("utf8", at + CENTRAL_FIXED, nameEnd),
      flags: directory.readUInt16LE(at + 8),
      method: directory.readUInt16LE(at + 10),
      crc32: directory.readUInt32LE(at + 16),
      compressedSize: directory.readUInt32LE(at + 20),
      uncompressedSize: directory.readUInt32LE(at + 24),
      localHeaderOffset: directory.readUInt32LE(at + 42),
      centralRecord: Buffer.from(directory.subarray(at, at + length)),
    };
    applyZip64(entry, directory.subarray(nameEnd, nameEnd + extraLength));
    if (!entries.has(entry.name)) entries.set(entry.name, entry);
    at += length;
  }
  return entries;
}

/** 读中央目录：Map<条目名, ZipEntry>，保持目录原顺序；重名条目只留第一条。 */
export function readCentralDirectory(fd, size, path) {
  const central = locateCentral(fd, size, path);
  return parseCentral(readExact(fd, central.start, central.length, path), central.count, path);
}
