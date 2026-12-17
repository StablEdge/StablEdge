/**
 * zip-write 单测用的最小 ZipReader（附录 A.1b 的接口），读内存里的 Buffer。
 * 只给测试用：正式读端是批 1 的 zip-read.mjs。支持 zip64 记录，够验证 zip-write 的输出。
 */

import { inflateRawSync } from "node:zlib";

const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const U32_MAX = 0xffffffff;

function readU64(buffer, at) {
  return buffer.readUInt32LE(at) + buffer.readUInt32LE(at + 4) * 0x100000000;
}

function findEnd(buffer) {
  for (let at = buffer.length - 22; at >= 0; at -= 1) {
    if (buffer.readUInt32LE(at) === SIG_EOCD) return at;
  }
  throw new Error("test zip reader: no end of central directory");
}

function centralBounds(buffer) {
  const end = findEnd(buffer);
  const locator = end - 20;
  if (locator >= 0 && buffer.readUInt32LE(locator) === SIG_ZIP64_LOCATOR) {
    const record = readU64(buffer, locator + 8);
    return { count: readU64(buffer, record + 32), start: readU64(buffer, record + 48) };
  }
  return { count: buffer.readUInt16LE(end + 10), start: buffer.readUInt32LE(end + 16) };
}

function applyZip64(entry, extra) {
  let at = 0;
  while (at + 4 <= extra.length) {
    const id = extra.readUInt16LE(at);
    const size = extra.readUInt16LE(at + 2);
    if (id === 1) {
      let field = at + 4;
      for (const key of ["uncompressedSize", "compressedSize", "localHeaderOffset"]) {
        if (entry[key] !== U32_MAX) continue;
        entry[key] = readU64(extra, field);
        field += 8;
      }
    }
    at += 4 + size;
  }
}

export function memoryZipReader(buffer) {
  const entries = new Map();
  const { count, start } = centralBounds(buffer);
  let at = start;
  for (let i = 0; i < count; i += 1) {
    if (buffer.readUInt32LE(at) !== SIG_CENTRAL) throw new Error("test zip reader: bad central record");
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const length = 46 + nameLength + extraLength + commentLength;
    const entry = {
      name: buffer.toString("utf8", at + 46, at + 46 + nameLength),
      flags: buffer.readUInt16LE(at + 8),
      method: buffer.readUInt16LE(at + 10),
      crc32: buffer.readUInt32LE(at + 16),
      compressedSize: buffer.readUInt32LE(at + 20),
      uncompressedSize: buffer.readUInt32LE(at + 24),
      localHeaderOffset: buffer.readUInt32LE(at + 42),
      centralRecord: Buffer.from(buffer.subarray(at, at + length)),
    };
    applyZip64(entry, buffer.subarray(at + 46 + nameLength, at + 46 + nameLength + extraLength));
    entries.set(entry.name, entry);
    at += length;
  }
  const dataStart = (entry) => {
    const head = entry.localHeaderOffset;
    return head + 30 + buffer.readUInt16LE(head + 26) + buffer.readUInt16LE(head + 28);
  };
  return {
    entries,
    readBytes: (offset, length) => Buffer.from(buffer.subarray(offset, offset + length)),
    /** 压缩后的原始数据（不含头），比对「原样拷贝」用。 */
    rawData(name) {
      const entry = entries.get(name);
      const from = dataStart(entry);
      return Buffer.from(buffer.subarray(from, from + entry.compressedSize));
    },
    read(name) {
      const raw = this.rawData(name);
      return entries.get(name).method === 0 ? raw : inflateRawSync(raw);
    },
    close() {},
  };
}
