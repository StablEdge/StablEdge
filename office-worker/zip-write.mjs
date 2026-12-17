/**
 * 按路径保存的 zip 写入（设计第 11.2 节）：没改的部件连同本地头、压缩数据、数据描述符**原样拷贝**
 * （不解压、不重压），改过的部件重新 deflate。读端是批 1 的 zip-read.mjs（附录 A.1b 的 ZipReader）。
 * - 部件顺序保持中央目录原顺序；新增的部件追加在最后。
 * - 中央目录逐条重建：保留原记录的版本、属性、时间、extra（去掉旧的 zip64 字段后按新偏移重算）和注释。
 * - 任何大小或偏移超过 32 位、或部件数超过 65535 时自动写 zip64 记录。
 * - 只写到 outputPath（宿主给的临时文件，见 tmpDir/save/），换文件由宿主做。
 */

import { closeSync, openSync, writeSync } from "node:fs";
import { deflateRawSync } from "node:zlib";

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_DESCRIPTOR = 0x08074b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const FLAG_DESCRIPTOR = 0x0008;
const FLAG_UTF8 = 0x0800;
const METHOD_DEFLATE = 8;
const ZIP64_EXTRA_ID = 0x0001;
const U16_MAX = 0xffff;
const U32_MAX = 0xffffffff;
const VERSION_DEFAULT = 20;
const VERSION_ZIP64 = 45;
const LOCAL_FIXED = 30;
const CENTRAL_FIXED = 46;
const COPY_CHUNK = 8 * 1024 * 1024;
const DEFLATE_LEVEL = 6;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

class OutputFile {
  constructor(path) {
    this.fd = openSync(path, "w");
    this.offset = 0;
  }

  write(buffer) {
    let done = 0;
    while (done < buffer.length) done += writeSync(this.fd, buffer, done, buffer.length - done);
    this.offset += buffer.length;
  }

  close() {
    if (this.fd !== null) closeSync(this.fd);
    this.fd = null;
  }
}

/** 64 位以内的整数写成小端 8 字节（Number 安全范围内足够）。 */
function writeU64(buffer, value, at) {
  buffer.writeUInt32LE(value % 0x100000000, at);
  buffer.writeUInt32LE(Math.floor(value / 0x100000000), at + 4);
}

function extraFields(extra) {
  const fields = [];
  let at = 0;
  while (at + 4 <= extra.length) {
    const id = extra.readUInt16LE(at);
    const size = extra.readUInt16LE(at + 2);
    fields.push({ id, data: extra.subarray(at + 4, at + 4 + size) });
    at += 4 + size;
  }
  return fields;
}

function withoutZip64(extra) {
  const kept = extraFields(extra).filter((field) => field.id !== ZIP64_EXTRA_ID);
  return Buffer.concat(
    kept.map((field) => {
      const head = Buffer.alloc(4);
      head.writeUInt16LE(field.id, 0);
      head.writeUInt16LE(field.data.length, 2);
      return Buffer.concat([head, field.data]);
    }),
  );
}

/** zip64 扩展字段：只放超过 32 位（或 force）的那几项，顺序固定为 原大小、压缩后大小、偏移。 */
function zip64Extra(values, force) {
  const big = values.filter((value) => force || value >= U32_MAX);
  if (big.length === 0) return Buffer.alloc(0);
  const extra = Buffer.alloc(4 + big.length * 8);
  extra.writeUInt16LE(ZIP64_EXTRA_ID, 0);
  extra.writeUInt16LE(big.length * 8, 2);
  big.forEach((value, index) => writeU64(extra, value, 4 + index * 8));
  return extra;
}

function u32OrMax(value, force) {
  return force || value >= U32_MAX ? U32_MAX : value;
}

/** 解析中央目录原始记录里批 2 要保留的字段。 */
function parseCentral(raw) {
  if (raw.readUInt32LE(0) !== SIG_CENTRAL) throw new Error("zip-write: bad central record signature");
  const nameLength = raw.readUInt16LE(28);
  const extraLength = raw.readUInt16LE(30);
  const commentLength = raw.readUInt16LE(32);
  const nameEnd = CENTRAL_FIXED + nameLength;
  return {
    madeBy: raw.readUInt16LE(4),
    needed: raw.readUInt16LE(6),
    flags: raw.readUInt16LE(8),
    method: raw.readUInt16LE(10),
    time: raw.readUInt16LE(12),
    date: raw.readUInt16LE(14),
    internalAttr: raw.readUInt16LE(36),
    externalAttr: raw.readUInt32LE(38),
    name: raw.subarray(CENTRAL_FIXED, nameEnd),
    extra: withoutZip64(raw.subarray(nameEnd, nameEnd + extraLength)),
    comment: raw.subarray(nameEnd + extraLength, nameEnd + extraLength + commentLength),
  };
}

function buildCentral(meta, sizes, offset, force) {
  const z64 = zip64Extra([sizes.uncompressed, sizes.compressed, offset], force);
  const extra = Buffer.concat([z64, meta.extra]);
  const head = Buffer.alloc(CENTRAL_FIXED);
  head.writeUInt32LE(SIG_CENTRAL, 0);
  head.writeUInt16LE(meta.madeBy, 4);
  head.writeUInt16LE(z64.length > 0 ? Math.max(meta.needed, VERSION_ZIP64) : meta.needed, 6);
  head.writeUInt16LE(meta.flags, 8);
  head.writeUInt16LE(meta.method, 10);
  head.writeUInt16LE(meta.time, 12);
  head.writeUInt16LE(meta.date, 14);
  head.writeUInt32LE(sizes.crc, 16);
  head.writeUInt32LE(u32OrMax(sizes.compressed, force), 20);
  head.writeUInt32LE(u32OrMax(sizes.uncompressed, force), 24);
  head.writeUInt16LE(meta.name.length, 28);
  head.writeUInt16LE(extra.length, 30);
  head.writeUInt16LE(meta.comment.length, 32);
  head.writeUInt16LE(0, 34);
  head.writeUInt16LE(meta.internalAttr, 36);
  head.writeUInt32LE(meta.externalAttr, 38);
  head.writeUInt32LE(u32OrMax(offset, force), 42);
  return Buffer.concat([head, meta.name, extra, meta.comment]);
}

function dosNow() {
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  const date = ((Math.max(now.getFullYear(), 1980) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  return { time, date };
}

function freshMeta(name) {
  const nameBytes = Buffer.from(name, "utf8");
  const ascii = nameBytes.length === name.length;
  return {
    madeBy: VERSION_DEFAULT,
    needed: VERSION_DEFAULT,
    flags: ascii ? 0 : FLAG_UTF8,
    method: METHOD_DEFLATE,
    ...dosNow(),
    internalAttr: 0,
    externalAttr: 0,
    name: nameBytes,
    extra: Buffer.alloc(0),
    comment: Buffer.alloc(0),
  };
}

/** 原样拷贝一个没改的部件：本地头 + 压缩数据 + 数据描述符。返回拷贝的字节数。 */
function copyEntry(reader, entry, out) {
  const head = reader.readBytes(entry.localHeaderOffset, LOCAL_FIXED);
  if (head.readUInt32LE(0) !== SIG_LOCAL) throw new Error(`zip-write: bad local header for ${entry.name}`);
  const nameLength = head.readUInt16LE(26);
  const extraLength = head.readUInt16LE(28);
  const headLength = LOCAL_FIXED + nameLength + extraLength;
  let total = headLength + entry.compressedSize;
  if (entry.flags & FLAG_DESCRIPTOR) {
    const localExtra = reader.readBytes(entry.localHeaderOffset + LOCAL_FIXED + nameLength, extraLength);
    const zip64 = extraFields(localExtra).some((field) => field.id === ZIP64_EXTRA_ID);
    const peek = reader.readBytes(entry.localHeaderOffset + total, 4);
    const signed = peek.length === 4 && peek.readUInt32LE(0) === SIG_DESCRIPTOR;
    total += (signed ? 4 : 0) + 4 + (zip64 ? 16 : 8);
  }
  for (let done = 0; done < total; ) {
    const length = Math.min(COPY_CHUNK, total - done);
    out.write(reader.readBytes(entry.localHeaderOffset + done, length));
    done += length;
  }
}

/** 写一个改过的部件（重新 deflate，不用数据描述符）。 */
function writeEntry(out, meta, data, force) {
  const compressed = deflateRawSync(data, { level: DEFLATE_LEVEL });
  const sizes = { crc: crc32(data), compressed: compressed.length, uncompressed: data.length };
  const z64 = zip64Extra([sizes.uncompressed, sizes.compressed], force);
  const flags = (meta.flags & ~FLAG_DESCRIPTOR & ~0x0001) | (meta.flags & FLAG_UTF8);
  const nextMeta = { ...meta, flags, method: METHOD_DEFLATE };
  const head = Buffer.alloc(LOCAL_FIXED);
  head.writeUInt32LE(SIG_LOCAL, 0);
  head.writeUInt16LE(z64.length > 0 ? VERSION_ZIP64 : Math.max(meta.needed, VERSION_DEFAULT), 4);
  head.writeUInt16LE(flags, 6);
  head.writeUInt16LE(METHOD_DEFLATE, 8);
  head.writeUInt16LE(meta.time, 10);
  head.writeUInt16LE(meta.date, 12);
  head.writeUInt32LE(sizes.crc, 14);
  head.writeUInt32LE(z64.length > 0 ? U32_MAX : sizes.compressed, 18);
  head.writeUInt32LE(z64.length > 0 ? U32_MAX : sizes.uncompressed, 22);
  head.writeUInt16LE(meta.name.length, 26);
  head.writeUInt16LE(z64.length, 28);
  out.write(Buffer.concat([head, meta.name, z64]));
  out.write(compressed);
  return { meta: nextMeta, sizes };
}

function writeEnd(out, count, cdStart, cdSize, force) {
  const zip64 = force || count >= U16_MAX || cdStart >= U32_MAX || cdSize >= U32_MAX;
  if (zip64) {
    const recordStart = out.offset;
    const record = Buffer.alloc(56);
    record.writeUInt32LE(SIG_ZIP64_EOCD, 0);
    writeU64(record, 44, 4);
    record.writeUInt16LE(VERSION_ZIP64, 12);
    record.writeUInt16LE(VERSION_ZIP64, 14);
    writeU64(record, count, 24);
    writeU64(record, count, 32);
    writeU64(record, cdSize, 40);
    writeU64(record, cdStart, 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(SIG_ZIP64_LOCATOR, 0);
    writeU64(locator, recordStart, 8);
    locator.writeUInt32LE(1, 16);
    out.write(Buffer.concat([record, locator]));
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(SIG_EOCD, 0);
  end.writeUInt16LE(zip64 ? U16_MAX : count, 8);
  end.writeUInt16LE(zip64 ? U16_MAX : count, 10);
  end.writeUInt32LE(zip64 ? U32_MAX : cdSize, 12);
  end.writeUInt32LE(zip64 ? U32_MAX : cdStart, 16);
  out.write(end);
}

/**
 * 以 reader 为底写出新 zip。
 * - replace：Map<部件名, Buffer>，替换已有部件（解压后的新内容）；名字不在包里时当新增。
 * - remove：Set<部件名>，删掉的部件。
 * - forceZip64：所有记录都写 zip64（只给测试用）。
 * 返回 `{ bytes, copied, rewritten, removed }`。
 */
export function writeZipFromReader(reader, outputPath, { replace = new Map(), remove = new Set(), forceZip64 = false } = {}) {
  const out = new OutputFile(outputPath);
  const central = [];
  const stats = { copied: 0, rewritten: 0, removed: 0 };
  try {
    for (const entry of reader.entries.values()) {
      if (remove.has(entry.name)) {
        stats.removed += 1;
        continue;
      }
      const offset = out.offset;
      const meta = parseCentral(entry.centralRecord);
      if (replace.has(entry.name)) {
        const written = writeEntry(out, meta, replace.get(entry.name), forceZip64);
        central.push(buildCentral(written.meta, written.sizes, offset, forceZip64));
        stats.rewritten += 1;
        continue;
      }
      copyEntry(reader, entry, out);
      const sizes = { crc: entry.crc32, compressed: entry.compressedSize, uncompressed: entry.uncompressedSize };
      central.push(buildCentral(meta, sizes, offset, forceZip64));
      stats.copied += 1;
    }
    for (const [name, data] of replace) {
      if (reader.entries.has(name)) continue;
      const offset = out.offset;
      const written = writeEntry(out, freshMeta(name), data, forceZip64);
      central.push(buildCentral(written.meta, written.sizes, offset, forceZip64));
      stats.rewritten += 1;
    }
    const cdStart = out.offset;
    for (const record of central) out.write(record);
    writeEnd(out, central.length, cdStart, out.offset - cdStart, forceZip64);
    return { bytes: out.offset, ...stats };
  } finally {
    out.close();
  }
}
