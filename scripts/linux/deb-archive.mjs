/**
 * 给打好的 deb 补上修订号的纯逻辑：打包工具对 deb 没有修订号配置，只能出包后改控制信息里的
 * Version 字段（0.4.5 → 0.4.5-1）。deb 是一个 ar 归档，里面的 control.tar.gz 装着 control 文件；
 * 这里只换 control 这一个文件，要装的文件（data 成员）一个字节不动。
 * 自己读写 ar、tar 而不调命令：只动得到这一处，别的字节原样照抄，也能在任何平台上测。
 */
import zlib from "node:zlib";

import { LINE_FEED } from "./runtimes-constants.mjs";

const LATIN1 = "latin1";
export const AR_MAGIC = "!<arch>\n";
export const AR_HEADER_BYTES = 60;
const AR_NAME = { at: 0, length: 16 };
const AR_SIZE = { at: 48, length: 10 };
const AR_HEADER_END = { at: 58, text: "`\n" };
/** 成员内容按偶数字节对齐，不足补一个换行。 */
const AR_ALIGN_BYTES = 2;
const AR_PADDING = "\n";
/** GNU 写法的成员名后面带一个斜杠。 */
const AR_NAME_TERMINATOR = "/";

export const TAR_BLOCK_BYTES = 512;
export const TAR_NAME = { at: 0, length: 100 };
export const TAR_SIZE = { at: 124, length: 12 };
export const TAR_CHECKSUM = { at: 148, length: 8 };
export const TAR_TYPE_AT = 156;
/** 普通文件：老格式写 NUL，新格式写字符 0。 */
export const TAR_REGULAR_TYPES = [0, "0".charCodeAt(0)];
const TAR_END_BLOCKS = 2;
const OCTAL = 8;
/** 校验和字段：六位八进制数，后面一个 NUL、一个空格；计算时这个字段按八个空格算。 */
const TAR_CHECKSUM_DIGITS = 6;
const TAR_CHECKSUM_TAIL = "\0 ";
const SPACE_CODE = " ".charCodeAt(0);

export const DEB_CONTROL_MEMBER = "control.tar.gz";
export const CONTROL_FILE = "control";
/** tar 里的名字可以带着这个开头（打包工具不带，dpkg-deb 自己打的带）。 */
const TAR_DOT_PREFIX = "./";
const FIELD = { PACKAGE: "Package", VERSION: "Version", ARCHITECTURE: "Architecture" };
const REVISION_SEPARATOR = "-";

/** tar、ar 头里的一个定长字段：到第一个 NUL 为止，去掉两头的空白。 */
export function tarField(buffer, { at, length }) {
  const text = buffer.toString(LATIN1, at, at + length);
  const end = text.indexOf("\0");
  return (end < 0 ? text : text.slice(0, end)).trim();
}

const field = tarField;

/** ar 成员的 60 字节头 → { name, size }；不是一个完整的头就抛错。 */
export function parseArHeader(header) {
  const size = Number(field(header, AR_SIZE));
  const intact =
    header.length === AR_HEADER_BYTES &&
    header.toString(LATIN1, AR_HEADER_END.at) === AR_HEADER_END.text &&
    Number.isInteger(size) &&
    size >= 0;
  if (!intact) throw new Error("ar 归档不完整或已损坏");
  const name = field(header, AR_NAME);
  return { name: name.endsWith(AR_NAME_TERMINATOR) ? name.slice(0, -1) : name, size };
}

/** 原来的头照抄一份，只把大小换掉。 */
export function arHeaderWithSize(header, size) {
  const head = Buffer.from(header);
  head.write(String(size).padEnd(AR_SIZE.length), AR_SIZE.at, LATIN1);
  return head;
}

/** 成员内容后面要补的对齐字节（没有就是空的）。 */
export function arPadding(size) {
  return Buffer.from(size % AR_ALIGN_BYTES === 0 ? "" : AR_PADDING, LATIN1);
}

/** ar 归档 → [{ name, header, data }]；header 是原来的 60 字节，写回时除了大小原样照抄。 */
export function parseAr(buffer) {
  if (buffer.toString(LATIN1, 0, AR_MAGIC.length) !== AR_MAGIC) throw new Error("不是 ar 归档");
  const members = [];
  let at = AR_MAGIC.length;
  while (at < buffer.length) {
    const header = buffer.subarray(at, at + AR_HEADER_BYTES);
    const { name, size } = parseArHeader(header);
    const dataAt = at + AR_HEADER_BYTES;
    if (dataAt + size > buffer.length) throw new Error("ar 归档不完整或已损坏");
    members.push({ name, header, data: buffer.subarray(dataAt, dataAt + size) });
    at = dataAt + size + (size % AR_ALIGN_BYTES);
  }
  return members;
}

/**
 * 成员列表 → 按顺序写出去就是一个 ar 归档的若干段。不拼成一整块：包有几百 MB，
 * 没改动的成员指向的还是读进来的那份内存，拼起来要再占一倍。
 */
export function arParts(members) {
  const parts = [Buffer.from(AR_MAGIC, LATIN1)];
  for (const { header, data } of members) {
    parts.push(arHeaderWithSize(header, data.length), data);
    if (data.length % AR_ALIGN_BYTES !== 0) parts.push(arPadding(data.length));
  }
  return parts;
}

function paddedBlocks(length) {
  return Math.ceil(length / TAR_BLOCK_BYTES) * TAR_BLOCK_BYTES;
}

function tarHeaderWithSize(original, size) {
  const header = Buffer.from(original);
  const digits = TAR_SIZE.length - 1;
  header.write(`${size.toString(OCTAL).padStart(digits, "0")}\0`, TAR_SIZE.at, LATIN1);
  header.fill(SPACE_CODE, TAR_CHECKSUM.at, TAR_CHECKSUM.at + TAR_CHECKSUM.length);
  const sum = header.reduce((total, byte) => total + byte, 0);
  const text = sum.toString(OCTAL).padStart(TAR_CHECKSUM_DIGITS, "0") + TAR_CHECKSUM_TAIL;
  header.write(text, TAR_CHECKSUM.at, LATIN1);
  return header;
}

/**
 * 把 tar 里的几个普通文件交给各自的 edit(文字) 改写，别的条目原样照抄。edits 是 { 文件名: edit }，
 * 文件名不带 ./ 开头。点了名的文件有一个找不到就抛错：没改成却不出声，包就是错的。
 */
export function rewriteFilesInTar(tar, edits) {
  const parts = [];
  const found = new Set();
  let at = 0;
  while (at + TAR_BLOCK_BYTES <= tar.length) {
    const header = tar.subarray(at, at + TAR_BLOCK_BYTES);
    if (header.every((byte) => byte === 0)) break;
    const size = Number.parseInt(field(header, TAR_SIZE), OCTAL);
    const next = at + TAR_BLOCK_BYTES + paddedBlocks(size);
    if (!Number.isInteger(size) || next > tar.length) throw new Error("tar 不完整或已损坏");
    const rawName = field(header, TAR_NAME);
    const name = rawName.startsWith(TAR_DOT_PREFIX)
      ? rawName.slice(TAR_DOT_PREFIX.length)
      : rawName;
    const editable = TAR_REGULAR_TYPES.includes(header[TAR_TYPE_AT]) && Object.hasOwn(edits, name);
    if (editable) {
      const edit = edits[name];
      const body = tar.subarray(at + TAR_BLOCK_BYTES, at + TAR_BLOCK_BYTES + size);
      const content = Buffer.from(edit(body.toString("utf-8")), "utf-8");
      const padding = Buffer.alloc(paddedBlocks(content.length) - content.length);
      parts.push(tarHeaderWithSize(header, content.length), content, padding);
      found.add(name);
    } else {
      parts.push(tar.subarray(at, next));
    }
    at = next;
  }
  for (const name of Object.keys(edits)) {
    if (!found.has(name)) throw new Error(`控制信息里没有 ${name} 文件`);
  }
  parts.push(Buffer.alloc(TAR_END_BLOCKS * TAR_BLOCK_BYTES));
  return Buffer.concat(parts);
}

/** 只改 control 这一个文件（补修订号用）。 */
export function rewriteControlInTar(tar, edit) {
  return rewriteFilesInTar(tar, { [CONTROL_FILE]: edit });
}

function controlField(lines, name) {
  const prefix = `${name}: `;
  const index = lines.findIndex((line) => line.startsWith(prefix));
  if (index < 0) throw new Error(`control 里没有 ${name} 字段`);
  return { index, value: lines[index].slice(prefix.length).trim() };
}

/**
 * control 文字里的 Version 补上修订号。返回 { text, fileName, version, changed }：
 * 已经是这个修订号时 changed 为 false（重跑一遍不出错）；带着别的修订号、或者版本和期望的不一样，抛错。
 */
export function controlWithRevision(text, expectedVersion, revision) {
  const lines = text.split(LINE_FEED);
  const version = controlField(lines, FIELD.VERSION);
  const wanted = `${expectedVersion}${REVISION_SEPARATOR}${revision}`;
  if (version.value !== expectedVersion && version.value !== wanted) {
    throw new Error(`包上的版本是 ${version.value}，应为 ${expectedVersion} 或 ${wanted}`);
  }
  lines[version.index] = `${FIELD.VERSION}: ${wanted}`;
  const name = controlField(lines, FIELD.PACKAGE).value;
  const architecture = controlField(lines, FIELD.ARCHITECTURE).value;
  return {
    text: lines.join(LINE_FEED),
    fileName: `${name}_${wanted}_${architecture}.deb`,
    version: wanted,
    changed: version.value !== wanted,
  };
}

/**
 * 整个 deb（Buffer）补上修订号。返回 { parts, fileName, version, changed }：parts 按顺序写出去
 * 就是新的 deb；changed 为 false 时它就是传进来的那一份。
 */
export function debWithRevision(deb, expectedVersion, revision) {
  const members = parseAr(deb);
  const control = members.find((member) => member.name === DEB_CONTROL_MEMBER);
  if (!control) {
    const names = members.map((member) => member.name).join("、");
    throw new Error(`deb 里没有 ${DEB_CONTROL_MEMBER}（有：${names}）`);
  }
  let result;
  const tar = rewriteControlInTar(zlib.gunzipSync(control.data), (text) => {
    result = controlWithRevision(text, expectedVersion, revision);
    return result.text;
  });
  const { fileName, version, changed } = result;
  if (!changed) return { parts: [deb], fileName, version, changed };
  control.data = zlib.gzipSync(tar);
  return { parts: arParts(members), fileName, version, changed };
}
