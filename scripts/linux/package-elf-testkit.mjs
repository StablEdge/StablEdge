/**
 * 读 ELF 的几份单测共用的假文件：按真实布局拼的最小 64 位小端 ELF。只给测试用，不进出包和包检查的流程。
 */

export const HEADER_BYTES = 64;
export const SECTION_BYTES = 64;
export const PROGRAM_HEADER_BYTES = 56;
export const STRINGS_SECTION_INDEX = 1;
export const PROGRAM_TYPE_LOAD = 1;
export const PROGRAM_TYPE_DYNAMIC = 2;
export const PROGRAM_TYPE_INTERPRETER = 3;
/** 动态表里一项的类型：表尾、点名要的库、这个库自己的名字（用来证明别的类型不会被当成要的库）。 */
export const DYNAMIC_TAG = { END: 0, NEEDED: 1, SONAME: 14 };
const RECORD_BYTES = 16;
const DYNAMIC_ENTRY_BYTES = 16;
const SECTION_TYPE_STRINGS = 3;
const SECTION_TYPE_DYNAMIC = 6;
const SECTION_TYPE_DYNSYM = 11;
const SECTION_TYPE_VERSION_NEEDS = 0x6ffffffe;
const SYMBOL_ENTRY_BYTES = 24;
/** 已定义的符号随便指一个非 0 的节；0 表示自己没有、要别人给。 */
const DEFINED_SECTION_INDEX = 1;

function sectionEntry({ type = 0, offset = 0, size = 0, link = 0, info = 0 }) {
  const entry = Buffer.alloc(SECTION_BYTES);
  entry.writeUInt32LE(type, 0x04);
  entry.writeBigUInt64LE(BigInt(offset), 0x18);
  entry.writeBigUInt64LE(BigInt(size), 0x20);
  entry.writeUInt32LE(link, 0x28);
  entry.writeUInt32LE(info, 0x2c);
  return entry;
}

function versionNeedRecords(needs, intern) {
  const records = [];
  needs.forEach(({ library, versions }, libraryIndex) => {
    const need = Buffer.alloc(RECORD_BYTES);
    need.writeUInt16LE(1, 0);
    need.writeUInt16LE(versions.length, 2);
    need.writeUInt32LE(intern(library), 4);
    need.writeUInt32LE(RECORD_BYTES, 8);
    const isLastLibrary = libraryIndex === needs.length - 1;
    need.writeUInt32LE(isLastLibrary ? 0 : RECORD_BYTES * (1 + versions.length), 12);
    records.push(need);
    versions.forEach((version, versionIndex) => {
      const aux = Buffer.alloc(RECORD_BYTES);
      aux.writeUInt32LE(intern(version), 8);
      aux.writeUInt32LE(versionIndex === versions.length - 1 ? 0 : RECORD_BYTES, 12);
      records.push(aux);
    });
  });
  return Buffer.concat(records);
}

function dynamicRecords(dynamic, intern) {
  return Buffer.concat(
    dynamic.map(([tag, name]) => {
      const entry = Buffer.alloc(DYNAMIC_ENTRY_BYTES);
      entry.writeBigUInt64LE(BigInt(tag), 0);
      entry.writeBigUInt64LE(BigInt(tag === DYNAMIC_TAG.END ? 0 : intern(name)), 8);
      return entry;
    }),
  );
}

function symbolRecords(symbols, intern) {
  // 第 0 项照规矩是全 0 的空符号。
  return Buffer.concat([
    Buffer.alloc(SYMBOL_ENTRY_BYTES),
    ...symbols.map(([name, defined]) => {
      const entry = Buffer.alloc(SYMBOL_ENTRY_BYTES);
      entry.writeUInt32LE(intern(name), 0);
      entry.writeUInt16LE(defined ? DEFINED_SECTION_INDEX : 0, 6);
      return entry;
    }),
  ]);
}

/**
 * 拼一个最小的 ELF：文件头、字符串表、“需要的版本”表、动态表、动态符号表、节表。
 * needs 是 [{ library, versions }]，为空时不带版本表（不带符号表时节表里版本表排在最后）。
 * dynamic 是动态表的各项 [类型, 名字]，原样照写，表尾（DYNAMIC_TAG.END）要自己给；不给 dynamic 就不带动态表。
 * symbols 是动态符号表的各项 [名字, 自己有没有]，不给就不带这张表；给了就排在节表最后。
 */
export function buildElf(needs, dynamic = null, symbols = null) {
  let strings = "\0";
  const intern = (name) => {
    const at = strings.length;
    strings += `${name}\0`;
    return at;
  };
  const needBytes = versionNeedRecords(needs, intern);
  const dynamicBytes = dynamic ? dynamicRecords(dynamic, intern) : Buffer.alloc(0);
  const symbolBytes = symbols ? symbolRecords(symbols, intern) : Buffer.alloc(0);
  const stringBytes = Buffer.from(strings, "latin1");
  const stringsOffset = HEADER_BYTES;
  const needsOffset = stringsOffset + stringBytes.length;
  const dynamicOffset = needsOffset + needBytes.length;
  const symbolsOffset = dynamicOffset + dynamicBytes.length;
  const sections = [
    sectionEntry({}),
    sectionEntry({ type: SECTION_TYPE_STRINGS, offset: stringsOffset, size: stringBytes.length }),
  ];
  if (dynamic) {
    sections.push(
      sectionEntry({
        type: SECTION_TYPE_DYNAMIC,
        offset: dynamicOffset,
        size: dynamicBytes.length,
        link: STRINGS_SECTION_INDEX,
      }),
    );
  }
  if (needs.length > 0) {
    sections.push(
      sectionEntry({
        type: SECTION_TYPE_VERSION_NEEDS,
        offset: needsOffset,
        size: needBytes.length,
        link: STRINGS_SECTION_INDEX,
        info: needs.length,
      }),
    );
  }
  if (symbols) {
    sections.push(
      sectionEntry({
        type: SECTION_TYPE_DYNSYM,
        offset: symbolsOffset,
        size: symbolBytes.length,
        link: STRINGS_SECTION_INDEX,
      }),
    );
  }
  const header = Buffer.alloc(HEADER_BYTES);
  Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1]).copy(header);
  header.writeBigUInt64LE(BigInt(symbolsOffset + symbolBytes.length), 0x28);
  header.writeUInt16LE(SECTION_BYTES, 0x3a);
  header.writeUInt16LE(sections.length, 0x3c);
  return Buffer.concat([header, stringBytes, needBytes, dynamicBytes, symbolBytes, ...sections]);
}

/** 把一个缓冲区当成文件，给出「读其中一段」的函数。 */
export function reader(buffer) {
  return (offset, length) => buffer.subarray(offset, offset + length);
}

/** 在一个 ELF 后面接一张程序头表，每项只填段的类型。 */
export function withProgramHeaders(elf, types) {
  const table = Buffer.alloc(PROGRAM_HEADER_BYTES * types.length);
  types.forEach((type, index) => table.writeUInt32LE(type, index * PROGRAM_HEADER_BYTES));
  const out = Buffer.concat([elf, table]);
  out.writeBigUInt64LE(BigInt(elf.length), 0x20);
  out.writeUInt16LE(PROGRAM_HEADER_BYTES, 0x36);
  out.writeUInt16LE(types.length, 0x38);
  return out;
}
