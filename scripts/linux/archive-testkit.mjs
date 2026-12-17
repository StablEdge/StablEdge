/**
 * 单测用的假 tar、假 deb（改纯终端包的几个测试共用），不是运行时代码。
 * 写出来的是打包工具实际写的那种样子（11-25 看过真包）：GNU 头、属主 0、名字不带 ./，
 * 超过 100 字节的名字前面放一个长名字条目。
 */
import zlib from "node:zlib";

export const TAR_BLOCK = 512;
export const TAR_TYPE = { FILE: "0", DIRECTORY: "5", LONG_NAME: "L", SYMLINK: "2" };
export const TAR_END = Buffer.alloc(2 * TAR_BLOCK);
/** 头里各字段的位置：改坏某一个字段的用例要用。 */
export const TAR_AT = { MODE: 100, UID: 108, SIZE: 124, CHECKSUM: 148, TYPE: 156, MAGIC: 257 };
const LATIN1 = "latin1";
const GNU_MAGIC = "ustar  \0";
const NAME_BYTES = 100;
const LONG_NAME_MARK = "././@LongLink";
const CHECKSUM_BYTES = 8;
const AR_MAGIC = "!<arch>\n";
const AR_HEADER_BYTES = 60;
/** deb 控制区里的维护脚本名。 */
const MAINTAINER_SCRIPTS = new Set(["preinst", "postinst", "prerm", "postrm", "config"]);

function octalField(value, length) {
  return `${value.toString(8).padStart(length - 1, "0")}\0`;
}

/** 头里的字节改过以后，把校验和重算一遍。 */
export function sealTarHeader(block) {
  block.fill(" ", TAR_AT.CHECKSUM, TAR_AT.CHECKSUM + CHECKSUM_BYTES);
  const sum = block.reduce((total, byte) => total + byte, 0);
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, TAR_AT.CHECKSUM, LATIN1);
  return block;
}

function tarHeader(name, size, type, mode) {
  const block = Buffer.alloc(TAR_BLOCK);
  block.write(name, 0, NAME_BYTES, "utf-8");
  block.write(octalField(mode, 8), TAR_AT.MODE, LATIN1);
  block.write(octalField(0, 8), TAR_AT.UID, LATIN1);
  block.write(octalField(0, 8), 116, LATIN1);
  block.write(octalField(size, 12), TAR_AT.SIZE, LATIN1);
  block.write(octalField(0, 12), 136, LATIN1);
  block.write(type, TAR_AT.TYPE, LATIN1);
  block.write(GNU_MAGIC, TAR_AT.MAGIC, LATIN1);
  return sealTarHeader(block);
}

function padded(body) {
  const total = Math.ceil(body.length / TAR_BLOCK) * TAR_BLOCK;
  return Buffer.concat([body, Buffer.alloc(total - body.length)]);
}

/** 一个条目的全部字节（名字太长时连它前面的长名字条目）。目录用 tarDir。 */
export function tarEntry(name, content = "", { type = TAR_TYPE.FILE, mode = 0o644 } = {}) {
  const body = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf-8");
  const nameBytes = Buffer.from(name, "utf-8");
  const lead = [];
  if (nameBytes.length > NAME_BYTES) {
    const longBody = Buffer.concat([nameBytes, Buffer.alloc(1)]);
    lead.push(
      tarHeader(LONG_NAME_MARK, longBody.length, TAR_TYPE.LONG_NAME, 0o644),
      padded(longBody),
    );
  }
  return Buffer.concat([...lead, tarHeader(name, body.length, type, mode), padded(body)]);
}

export function tarDir(name, mode = 0o755) {
  return tarEntry(`${name}/`, "", { type: TAR_TYPE.DIRECTORY, mode });
}

export function tarOf(entries) {
  return Buffer.concat([...entries, TAR_END]);
}

export function arMember(name, data) {
  const header = Buffer.alloc(AR_HEADER_BYTES, " ");
  header.write(name, 0, LATIN1);
  header.write("0", 16, LATIN1);
  header.write("0", 28, LATIN1);
  header.write("0", 34, LATIN1);
  header.write("100644", 40, LATIN1);
  header.write(String(data.length), 48, LATIN1);
  header.write("`\n", 58, LATIN1);
  return Buffer.concat([header, data, Buffer.alloc(data.length % 2, "\n")]);
}

/**
 * 一个假 deb。controlFiles 是 { 文件名: 正文 }（control、md5sums、postrm……），dataEntries 是 tarEntry、tarDir
 * 的结果；level 是压要装的文件用的级别（不给就是默认）。
 */
export function debOf({ controlFiles, dataEntries, level, dataMember = "data.tar.gz" }) {
  // 维护脚本和真包一样可执行：dpkg-deb --build 要求它们是 0555～0775，644 会被拒。
  const modeOf = (name) => (MAINTAINER_SCRIPTS.has(name) ? 0o755 : 0o644);
  const control = tarOf(
    Object.entries(controlFiles).map(([name, text]) =>
      tarEntry(name, text, { mode: modeOf(name) }),
    ),
  );
  return Buffer.concat([
    Buffer.from(AR_MAGIC, LATIN1),
    arMember("debian-binary", Buffer.from("2.0\n")),
    arMember("control.tar.gz", zlib.gzipSync(control)),
    arMember(dataMember, zlib.gzipSync(tarOf(dataEntries), { level })),
  ]);
}
