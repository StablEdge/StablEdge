/**
 * check-package 的纯逻辑之三：读 64 位小端 ELF 的“需要的符号版本”表，算出程序要求的 glibc 版本；
 * 读程序头表，判断程序是静态链接还是动态链接、一个文件加载时要不要去找别的库；读动态表，列出它点名要的库。
 * 自己读而不调 objdump、readelf：检查机器上不一定装了 binutils，纯函数也能在任何平台上测。
 * 只看得到这个文件自己的要求。辅助程序运行时还会再解出一批库，那批库的要求这里看不到，
 * 要靠在最老的系统上真装真跑。
 */

const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);
const ELF_HEADER_BYTES = 64;
const CLASS_OFFSET = 4;
const CLASS_64_BIT = 2;
const DATA_OFFSET = 5;
const DATA_LITTLE_ENDIAN = 1;
/** 文件头里节表的位置、每项大小、项数。 */
const HEADER_SECTION_TABLE = 0x28;
const HEADER_SECTION_ENTRY_BYTES = 0x3a;
const HEADER_SECTION_COUNT = 0x3c;
/** 文件头里程序头表的位置、每项大小、项数；每一项开头的 4 个字节是段的类型。 */
const HEADER_PROGRAM_TABLE = 0x20;
const HEADER_PROGRAM_ENTRY_BYTES = 0x36;
const HEADER_PROGRAM_COUNT = 0x38;
const PROGRAM_TYPE_DYNAMIC = 2;
const PROGRAM_TYPE_INTERPRETER = 3;
/** 节表每一项里用到的字段。 */
const SECTION_TYPE = 0x04;
const SECTION_OFFSET = 0x18;
const SECTION_SIZE = 0x20;
const SECTION_LINK = 0x28;
const SECTION_INFO = 0x2c;
const SECTION_TYPE_VERSION_NEEDS = 0x6ffffffe;
const SECTION_TYPE_DYNAMIC = 6;
const SECTION_TYPE_DYNSYM = 11;
/** 动态符号表：每项 24 个字节；前 4 个是名字在字符串表里的位置，第 6、7 个是所在的节，0 表示自己没有、要别人给。 */
const SYMBOL_ENTRY_BYTES = 24;
const SYMBOL_SECTION_INDEX = 6;
const SECTION_INDEX_UNDEFINED = 0;
/** 动态表：每项 16 个字节，前 8 个是类型，后 8 个是值；类型 1 的值是一个库名在字符串表里的位置，类型 0 是表尾。 */
const DYNAMIC_ENTRY_BYTES = 16;
const DYNAMIC_VALUE = 8;
const DYNAMIC_TAG_END = 0n;
const DYNAMIC_TAG_NEEDED = 1n;
/** “需要的版本”表：每个库一项，后面跟这个库名下的各个版本。 */
const NEED_VERSION_COUNT = 2;
const NEED_FIRST_VERSION = 8;
const NEED_NEXT = 12;
const VERSION_NAME = 8;
const VERSION_NEXT = 12;

/** GLIBC_2.35、GLIBC_2.2.5 算数；GLIBC_PRIVATE、GLIBCXX_3.4 不是 glibc 的发布版本。 */
const GLIBC_VERSION_PATTERN = /^GLIBC_(\d+(?:\.\d+)+)$/;

function readSections(header, readAt) {
  const tableOffset = Number(header.readBigUInt64LE(HEADER_SECTION_TABLE));
  const entryBytes = header.readUInt16LE(HEADER_SECTION_ENTRY_BYTES);
  const count = header.readUInt16LE(HEADER_SECTION_COUNT);
  if (tableOffset === 0 || count === 0) {
    // 没有节表就无从判断；当成“没有要求”会让超线的程序混过去。
    throw new Error("ELF 文件没有节表，读不出需要的符号版本");
  }
  const table = readAt(tableOffset, entryBytes * count);
  return Array.from({ length: count }, (_, index) => {
    const at = index * entryBytes;
    return {
      type: table.readUInt32LE(at + SECTION_TYPE),
      offset: Number(table.readBigUInt64LE(at + SECTION_OFFSET)),
      size: Number(table.readBigUInt64LE(at + SECTION_SIZE)),
      link: table.readUInt32LE(at + SECTION_LINK),
      info: table.readUInt32LE(at + SECTION_INFO),
    };
  });
}

/**
 * 一张表（table）用的字符串表：返回「按位置取名字」的函数。what 是报错里对这张表、对名字的叫法。
 * 找不到结尾时照样截取会得到一个错名字，错名字对不上要查的格式，等于当成“没有要求”放过去，所以直接报错。
 */
function stringTableOf(sections, table, readAt, what) {
  const strings = sections[table.link];
  if (!strings) throw new Error(`ELF 文件的${what.table}指向的字符串表不存在，文件已损坏`);
  const names = readAt(strings.offset, strings.size);
  return (offset) => {
    const end = names.indexOf(0, offset);
    if (end < 0) throw new Error(`ELF 文件里有一个${what.name}没有结尾，文件已损坏`);
    return names.toString("latin1", offset, end);
  };
}

function readVersionNames(sections, readAt) {
  const needs = sections.find((section) => section.type === SECTION_TYPE_VERSION_NEEDS);
  // 静态链接的程序（内置的 rg）没有这张表，对 glibc 没有要求。
  if (!needs) return [];
  const nameAt = stringTableOf(sections, needs, readAt, { table: "版本表", name: "版本名" });
  const table = readAt(needs.offset, needs.size);
  const versions = [];
  let need = 0;
  for (let library = 0; library < needs.info; library += 1) {
    let version = need + table.readUInt32LE(need + NEED_FIRST_VERSION);
    const count = table.readUInt16LE(need + NEED_VERSION_COUNT);
    for (let index = 0; index < count; index += 1) {
      versions.push(nameAt(table.readUInt32LE(version + VERSION_NAME)));
      version += table.readUInt32LE(version + VERSION_NEXT);
    }
    need += table.readUInt32LE(need + NEED_NEXT);
  }
  return versions;
}

function readLibraryNames(sections, readAt) {
  const dynamic = sections.find((section) => section.type === SECTION_TYPE_DYNAMIC);
  // 纯静态的程序没有动态表，一个库也不要。
  if (!dynamic) return [];
  const nameAt = stringTableOf(sections, dynamic, readAt, { table: "动态表", name: "库名" });
  const table = readAt(dynamic.offset, dynamic.size);
  const libraries = [];
  for (let at = 0; at + DYNAMIC_ENTRY_BYTES <= table.length; at += DYNAMIC_ENTRY_BYTES) {
    const tag = table.readBigUInt64LE(at);
    if (tag === DYNAMIC_TAG_END) break;
    if (tag === DYNAMIC_TAG_NEEDED) {
      libraries.push(nameAt(Number(table.readBigUInt64LE(at + DYNAMIC_VALUE))));
    }
  }
  return libraries;
}

function readDefinedSymbols(sections, readAt) {
  const symbols = sections.find((section) => section.type === SECTION_TYPE_DYNSYM);
  if (!symbols) return new Set();
  const nameAt = stringTableOf(sections, symbols, readAt, { table: "动态符号表", name: "符号名" });
  const table = readAt(symbols.offset, symbols.size);
  const names = new Set();
  for (let at = 0; at + SYMBOL_ENTRY_BYTES <= table.length; at += SYMBOL_ENTRY_BYTES) {
    if (table.readUInt16LE(at + SYMBOL_SECTION_INDEX) === SECTION_INDEX_UNDEFINED) continue;
    const name = nameAt(table.readUInt32LE(at));
    if (name) names.add(name);
  }
  return names;
}

function readHeader(readAt) {
  const header = readAt(0, ELF_HEADER_BYTES);
  const isElf64 =
    header.length === ELF_HEADER_BYTES &&
    header.subarray(0, ELF_MAGIC.length).equals(ELF_MAGIC) &&
    header[CLASS_OFFSET] === CLASS_64_BIT &&
    header[DATA_OFFSET] === DATA_LITTLE_ENDIAN;
  if (!isElf64) throw new Error("不是 64 位小端 ELF 文件");
  return header;
}

/** Buffer 越界读是文件被截断或表里的位置不对，换成看得懂的说法。 */
function guardTruncated(read) {
  try {
    return read();
  } catch (err) {
    if (err instanceof RangeError) throw new Error("ELF 文件不完整或已损坏", { cause: err });
    throw err;
  }
}

/**
 * readAt(offset, length) 返回文件里这一段的 Buffer（读不满就返回短的）。
 * 返回程序要求的全部符号版本名，如 ["GLIBC_2.39", "GLIBC_2.2.5", "GCC_3.0"]。
 */
export function neededSymbolVersions(readAt) {
  const header = readHeader(readAt);
  return guardTruncated(() => readVersionNames(readSections(header, readAt), readAt));
}

/**
 * 这个文件自己点名要的库（动态表里的 NEEDED），如 ["libgtk-3.so.0", "libc.so.6"]；纯静态的返回空表。
 * 只有它直接要的：它要的库再去要的库不在里面。从节表找动态表，没有节表的文件读不了，直接报错。
 */
export function neededLibraries(readAt) {
  const header = readHeader(readAt);
  return guardTruncated(() => readLibraryNames(readSections(header, readAt), readAt));
}

/**
 * 这个文件自己导出、给加载进来的库用的符号名（动态符号表里自己有的那些）。内置的 python3 静态带着解释器，
 * 扩展模块要的 Py 开头的符号就是它给的；装后检查拿这张表去对扩展模块缺的符号。没有这张表返回空集。
 */
export function definedDynamicSymbols(readAt) {
  const header = readHeader(readAt);
  return guardTruncated(() => readDefinedSymbols(readSections(header, readAt), readAt));
}

/** 文件开头是不是 ELF 的标记。只看这 4 个字节：别的位数、别的字节序的也算，读不读得了由后面的函数报。 */
export function hasElfMagic(readAt) {
  return readAt(0, ELF_MAGIC.length).equals(ELF_MAGIC);
}

/** 程序头表里各段的类型；没有程序头表返回 null。 */
function segmentTypes(readAt) {
  const header = readHeader(readAt);
  const tableOffset = Number(header.readBigUInt64LE(HEADER_PROGRAM_TABLE));
  const entryBytes = header.readUInt16LE(HEADER_PROGRAM_ENTRY_BYTES);
  const count = header.readUInt16LE(HEADER_PROGRAM_COUNT);
  if (tableOffset === 0 || count === 0) return null;
  return guardTruncated(() => {
    const table = readAt(tableOffset, entryBytes * count);
    return Array.from({ length: count }, (_, index) => table.readUInt32LE(index * entryBytes));
  });
}

/**
 * 程序是不是动态链接的。动态链接的可执行程序都带一个“解释器”段，写明由哪个动态加载器来启动它；
 * 静态链接的（包括位置无关的静态程序）没有这一段，启动时不经过加载器，LD_PRELOAD 对它不起作用。
 */
export function isDynamicallyLinked(readAt) {
  const types = segmentTypes(readAt);
  // 没有程序头表的不是能执行的程序；当成“静态”会让一个根本起不来的文件混过去。
  if (types === null) throw new Error("ELF 文件没有程序头表，判断不了是静态还是动态链接");
  return types.includes(PROGRAM_TYPE_INTERPRETER);
}

/**
 * 这个文件加载时要不要由动态加载器去找别的库、解符号：带“动态”段的都要，动态链接的程序和共享库都在内。
 * 共享库没有“解释器”段，不能拿 isDynamicallyLinked 问。纯静态的程序、还没链接的目标文件（没有程序头表）不要。
 * 位置无关的静态程序也带这一段（给自己重定位用），会算进来；ldd 对它只答一句“静态链接”，不会误报。
 */
export function needsLoader(readAt) {
  return segmentTypes(readAt)?.includes(PROGRAM_TYPE_DYNAMIC) ?? false;
}

/** "2.35" 和 "2.4" 这样的版本号按数字逐段比：负数表示 a 低，正数表示 a 高。 */
export function compareDotted(a, b) {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** 版本名列表里最高的 glibc 版本（如 "2.39"）；一个都没有时返回 null。 */
export function highestGlibc(versionNames) {
  let top = null;
  for (const name of versionNames) {
    const version = GLIBC_VERSION_PATTERN.exec(name)?.[1];
    if (version && (top === null || compareDotted(version, top) > 0)) top = version;
  }
  return top;
}

/** 程序要求的 glibc 高于上限时返回不合格说明，否则返回 null。 */
export function glibcFailure(program, versionNames, limit) {
  const highest = highestGlibc(versionNames);
  if (highest === null || compareDotted(highest, limit) <= 0) return null;
  return `${program} 要求 glibc ${highest}，高于上限 ${limit}（要在支持的最老系统上构建）`;
}
