import assert from "node:assert/strict";
import test from "node:test";

import { MAX_GLIBC_VERSION } from "./package-constants.mjs";
import {
  compareDotted,
  definedDynamicSymbols,
  glibcFailure,
  hasElfMagic,
  highestGlibc,
  isDynamicallyLinked,
  needsLoader,
  neededLibraries,
  neededSymbolVersions,
} from "./package-elf.mjs";
import {
  DYNAMIC_TAG,
  PROGRAM_HEADER_BYTES,
  PROGRAM_TYPE_DYNAMIC,
  PROGRAM_TYPE_INTERPRETER,
  PROGRAM_TYPE_LOAD,
  SECTION_BYTES,
  STRINGS_SECTION_INDEX,
  buildElf,
  reader,
  withProgramHeaders,
} from "./package-elf-testkit.mjs";

const PROGRAM = "/usr/bin/stabledge";

const NEEDS_NEW_GLIBC = [
  { library: "libc.so.6", versions: ["GLIBC_2.2.5", "GLIBC_2.39", "GLIBC_PRIVATE"] },
  { library: "libstdc++.so.6", versions: ["GLIBCXX_3.4.30"] },
];

test("版本表：两个库下的版本名按顺序全部读出，最高的 glibc 是 2.39，超过上限时报出程序和两个数字", () => {
  const versions = neededSymbolVersions(reader(buildElf(NEEDS_NEW_GLIBC)));
  assert.deepEqual(versions, ["GLIBC_2.2.5", "GLIBC_2.39", "GLIBC_PRIVATE", "GLIBCXX_3.4.30"]);
  assert.equal(highestGlibc(versions), "2.39");
  assert.match(
    glibcFailure(PROGRAM, versions, MAX_GLIBC_VERSION),
    /^\/usr\/bin\/stabledge 要求 glibc 2\.39，高于上限 2\.35/,
  );
  assert.equal(glibcFailure(PROGRAM, versions, "2.39"), null);
});

test("版本表：正好等于上限的放行；静态链接的程序没有版本表，不算不合格", () => {
  const atLimit = [
    { library: "libc.so.6", versions: ["GLIBC_2.14", `GLIBC_${MAX_GLIBC_VERSION}`] },
  ];
  const versions = neededSymbolVersions(reader(buildElf(atLimit)));
  assert.equal(glibcFailure(PROGRAM, versions, MAX_GLIBC_VERSION), null);
  const none = neededSymbolVersions(reader(buildElf([])));
  assert.deepEqual(none, []);
  assert.equal(highestGlibc(none), null);
  assert.equal(glibcFailure(PROGRAM, none, MAX_GLIBC_VERSION), null);
});

test("读不了的文件直接报错，不当成没有要求：不是 ELF、32 位、没有节表、被截断", () => {
  const good = buildElf(NEEDS_NEW_GLIBC);
  assert.throws(
    () => neededSymbolVersions(reader(Buffer.from("#!/bin/sh\n"))),
    /不是 64 位小端 ELF/,
  );
  const elf32 = Buffer.from(good);
  elf32[4] = 1;
  assert.throws(() => neededSymbolVersions(reader(elf32)), /不是 64 位小端 ELF/);
  const noSections = Buffer.from(good);
  noSections.writeUInt16LE(0, 0x3c);
  assert.throws(() => neededSymbolVersions(reader(noSections)), /没有节表/);
  const truncated = good.subarray(0, good.length - SECTION_BYTES);
  assert.throws(() => neededSymbolVersions(reader(truncated)), /不完整或已损坏/);
});

test("版本表本身坏了也直接报错：指向不存在的字符串表、版本名没有结尾", () => {
  const good = buildElf(NEEDS_NEW_GLIBC);
  const sectionTable = Number(good.readBigUInt64LE(0x28));
  const sectionCount = good.readUInt16LE(0x3c);
  const needsEntry = sectionTable + (sectionCount - 1) * SECTION_BYTES;
  const badLink = Buffer.from(good);
  badLink.writeUInt32LE(sectionCount, needsEntry + 0x28);
  assert.throws(() => neededSymbolVersions(reader(badLink)), /字符串表不存在/);
  const stringsEntry = sectionTable + STRINGS_SECTION_INDEX * SECTION_BYTES;
  const stringsEnd =
    Number(good.readBigUInt64LE(stringsEntry + 0x18)) +
    Number(good.readBigUInt64LE(stringsEntry + 0x20));
  const unterminated = Buffer.from(good);
  unterminated[stringsEnd - 1] = "X".charCodeAt(0);
  assert.throws(() => neededSymbolVersions(reader(unterminated)), /版本名没有结尾/);
});

test("要的库：动态表里点名的按顺序全部读出，别的类型不算，读到表尾就停；没有动态表的（纯静态）是空表", () => {
  const dynamic = [
    [DYNAMIC_TAG.NEEDED, "libgtk-3.so.0"],
    [DYNAMIC_TAG.SONAME, "libself.so.1"],
    [DYNAMIC_TAG.NEEDED, "libc.so.6"],
    [DYNAMIC_TAG.END, ""],
    // 表尾后面的是预留的空位，里面有什么都不算。
    [DYNAMIC_TAG.NEEDED, "libafter-end.so"],
  ];
  assert.deepEqual(neededLibraries(reader(buildElf([], dynamic))), ["libgtk-3.so.0", "libc.so.6"]);
  // 版本表和动态表都在时各读各的。
  const both = reader(buildElf(NEEDS_NEW_GLIBC, dynamic));
  assert.deepEqual(neededLibraries(both), ["libgtk-3.so.0", "libc.so.6"]);
  assert.equal(highestGlibc(neededSymbolVersions(both)), "2.39");
  assert.deepEqual(neededLibraries(reader(buildElf([], [[DYNAMIC_TAG.END, ""]]))), []);
  assert.deepEqual(neededLibraries(reader(buildElf(NEEDS_NEW_GLIBC))), []);
  // 没有表尾的读到节的末尾为止。
  const unended = buildElf([], [[DYNAMIC_TAG.NEEDED, "libm.so.6"]]);
  assert.deepEqual(neededLibraries(reader(unended)), ["libm.so.6"]);
});

test("要的库读不了的直接报错，不当成一个库也不要：不是 ELF、没有节表、字符串表不存在、库名没有结尾", () => {
  const good = buildElf(
    [],
    [
      [DYNAMIC_TAG.NEEDED, "libc.so.6"],
      [DYNAMIC_TAG.END, ""],
    ],
  );
  assert.throws(() => neededLibraries(reader(Buffer.from("#!/bin/sh\n"))), /不是 64 位小端 ELF/);
  const noSections = Buffer.from(good);
  noSections.writeUInt16LE(0, 0x3c);
  assert.throws(() => neededLibraries(reader(noSections)), /没有节表/);
  const sectionTable = Number(good.readBigUInt64LE(0x28));
  const sectionCount = good.readUInt16LE(0x3c);
  const dynamicEntry = sectionTable + (sectionCount - 1) * SECTION_BYTES;
  const badLink = Buffer.from(good);
  badLink.writeUInt32LE(sectionCount, dynamicEntry + 0x28);
  assert.throws(() => neededLibraries(reader(badLink)), /动态表指向的字符串表不存在/);
  const stringsEntry = sectionTable + STRINGS_SECTION_INDEX * SECTION_BYTES;
  const stringsEnd =
    Number(good.readBigUInt64LE(stringsEntry + 0x18)) +
    Number(good.readBigUInt64LE(stringsEntry + 0x20));
  const unterminated = Buffer.from(good);
  unterminated[stringsEnd - 1] = "X".charCodeAt(0);
  assert.throws(() => neededLibraries(reader(unterminated)), /库名没有结尾/);
});

test("导出的符号：动态符号表里自己有的都读出，要别人给的和空名字的不算；没有这张表是空集", () => {
  const symbols = [
    ["PyExc_ValueError", true],
    ["memcpy", false],
    ["PyLong_FromLong", true],
  ];
  const elf = buildElf([], [[DYNAMIC_TAG.NEEDED, "libc.so.6"]], symbols);
  assert.deepEqual(
    [...definedDynamicSymbols(reader(elf))],
    ["PyExc_ValueError", "PyLong_FromLong"],
  );
  // 加了符号表不影响别的表。
  assert.deepEqual(neededLibraries(reader(elf)), ["libc.so.6"]);
  assert.equal(definedDynamicSymbols(reader(buildElf([]))).size, 0);
  assert.throws(
    () => definedDynamicSymbols(reader(Buffer.from("#!/bin/sh\n"))),
    /不是 64 位小端 ELF/,
  );
  const sectionTable = Number(elf.readBigUInt64LE(0x28));
  const sectionCount = elf.readUInt16LE(0x3c);
  const badLink = Buffer.from(elf);
  badLink.writeUInt32LE(sectionCount, sectionTable + (sectionCount - 1) * SECTION_BYTES + 0x28);
  assert.throws(() => definedDynamicSymbols(reader(badLink)), /动态符号表指向的字符串表不存在/);
});

test("链接方式：带解释器段的是动态链接，不带的是静态链接（位置无关的静态程序带动态段但不带解释器段）", () => {
  const base = buildElf([]);
  const dynamic = withProgramHeaders(base, [PROGRAM_TYPE_LOAD, PROGRAM_TYPE_INTERPRETER]);
  assert.equal(isDynamicallyLinked(reader(dynamic)), true);
  const staticPie = withProgramHeaders(base, [PROGRAM_TYPE_LOAD, PROGRAM_TYPE_DYNAMIC]);
  assert.equal(isDynamicallyLinked(reader(staticPie)), false);
  assert.equal(isDynamicallyLinked(reader(withProgramHeaders(base, [PROGRAM_TYPE_LOAD]))), false);
});

test("链接方式判断不了的直接报错，不当成静态：不是 ELF、没有程序头表、程序头表被截断", () => {
  assert.throws(
    () => isDynamicallyLinked(reader(Buffer.from("#!/bin/sh\n"))),
    /不是 64 位小端 ELF/,
  );
  assert.throws(() => isDynamicallyLinked(reader(buildElf([]))), /没有程序头表/);
  const whole = withProgramHeaders(buildElf([]), [PROGRAM_TYPE_LOAD, PROGRAM_TYPE_INTERPRETER]);
  const truncated = whole.subarray(0, whole.length - PROGRAM_HEADER_BYTES);
  assert.throws(() => isDynamicallyLinked(reader(truncated)), /不完整或已损坏/);
});

test("要不要加载器去找库：带动态段的都要（共享库没有解释器段也要），纯静态的和没有程序头表的不要", () => {
  const base = buildElf([]);
  const program = [PROGRAM_TYPE_LOAD, PROGRAM_TYPE_INTERPRETER, PROGRAM_TYPE_DYNAMIC];
  assert.equal(needsLoader(reader(withProgramHeaders(base, program))), true);
  const sharedObject = withProgramHeaders(base, [PROGRAM_TYPE_LOAD, PROGRAM_TYPE_DYNAMIC]);
  assert.equal(needsLoader(reader(sharedObject)), true);
  assert.equal(isDynamicallyLinked(reader(sharedObject)), false);
  assert.equal(needsLoader(reader(withProgramHeaders(base, [PROGRAM_TYPE_LOAD]))), false);
  assert.equal(needsLoader(reader(base)), false);
});

test("ELF 标记只看开头 4 个字节；标记对但读不了的（32 位、被截断）要报错，不当成不用查", () => {
  const whole = withProgramHeaders(buildElf([]), [PROGRAM_TYPE_LOAD, PROGRAM_TYPE_DYNAMIC]);
  assert.equal(hasElfMagic(reader(whole)), true);
  assert.equal(hasElfMagic(reader(Buffer.from("#!/bin/sh\n"))), false);
  assert.equal(hasElfMagic(reader(Buffer.from("\x7fEL", "latin1"))), false);
  assert.equal(hasElfMagic(reader(Buffer.alloc(0))), false);
  const elf32 = Buffer.from(whole);
  elf32[4] = 1;
  assert.equal(hasElfMagic(reader(elf32)), true);
  assert.throws(() => needsLoader(reader(elf32)), /不是 64 位小端 ELF/);
  const truncated = whole.subarray(0, whole.length - PROGRAM_HEADER_BYTES);
  assert.throws(() => needsLoader(reader(truncated)), /不完整或已损坏/);
});

test("版本号按数字逐段比，不按字符串比；不是 glibc 发布版本的名字不参与", () => {
  assert.ok(compareDotted("2.4", "2.35") < 0);
  assert.ok(compareDotted("2.39", "2.35") > 0);
  assert.ok(compareDotted("2.2.5", "2.3") < 0);
  assert.equal(compareDotted("2.35", "2.35.0"), 0);
  assert.equal(highestGlibc(["GLIBC_2.4", "GLIBC_2.35", "GLIBC_2.9"]), "2.35");
  assert.equal(highestGlibc(["GLIBC_PRIVATE", "GLIBCXX_3.4.30", "GCC_3.0"]), null);
});
