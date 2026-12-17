/**
 * 更新安装小程序相关的几份单测共用的假数据：更新公钥、最小的 ELF 文件。只给测试用，不进出包和包检查的流程。
 */

const ELF_HEADER_BYTES = 64;
const PROGRAM_HEADER_BYTES = 56;
/** 文件头里程序头表的位置、每项大小、项数（和 package-elf.mjs 读的是同一处）。 */
const HEADER_PROGRAM_TABLE = 0x20;
const HEADER_PROGRAM_ENTRY_BYTES = 0x36;
const HEADER_PROGRAM_COUNT = 0x38;
export const SEGMENT = { LOAD: 1, DYNAMIC: 2, INTERPRETER: 3 };
/** minisign 公钥那一行解开是 42 字节：2 字节算法、8 字节密钥编号、32 字节公钥。 */
const KEY_LINE_BYTES = 42;
const KEY_ID_HEX_CHARS = 16;

/** 公钥文件的第二行。fill 不同，得到的就是不同的公钥。 */
export function keyLine(fill) {
  return Buffer.alloc(KEY_LINE_BYTES, fill).toString("base64");
}

/**
 * 和 STABLEDGE_UPDATER_PUBKEY 同一种形态的公钥：minisign 公钥文件整个再做一次 base64。
 * comment 不给时第一行和打包工具生成的一样（说明后面跟 16 位密钥编号）。
 */
export function updaterPubkey(
  fill,
  comment = `minisign public key: ${"A".repeat(KEY_ID_HEX_CHARS)}`,
) {
  return Buffer.from(`untrusted comment: ${comment}\n${keyLine(fill)}\n`).toString("base64");
}

/** 一个最小的 64 位小端 ELF：文件头后面跟程序头表，每项只填段的类型；tail 接在最后（放字符串常量用）。 */
export function elfProgram(segmentTypes, tail = Buffer.alloc(0)) {
  const header = Buffer.alloc(ELF_HEADER_BYTES);
  Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1]).copy(header);
  header.writeBigUInt64LE(BigInt(ELF_HEADER_BYTES), HEADER_PROGRAM_TABLE);
  header.writeUInt16LE(PROGRAM_HEADER_BYTES, HEADER_PROGRAM_ENTRY_BYTES);
  header.writeUInt16LE(segmentTypes.length, HEADER_PROGRAM_COUNT);
  const table = Buffer.alloc(PROGRAM_HEADER_BYTES * segmentTypes.length);
  segmentTypes.forEach((type, index) => table.writeUInt32LE(type, index * PROGRAM_HEADER_BYTES));
  return Buffer.concat([header, table, Buffer.from(tail)]);
}

/** 静态链接的程序，里面带着这些字符串常量（一个挨一个，中间没有分隔）。 */
export function staticProgram(...strings) {
  return elfProgram([SEGMENT.LOAD], Buffer.from(strings.join("")));
}
