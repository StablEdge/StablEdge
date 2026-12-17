import assert from "node:assert/strict";
import test from "node:test";

import {
  INVALIDATION_MODE,
  PACKAGED_PYC_GLOB,
  PYC_HEADER_BYTES,
  PYTHON_INSTALL_DIR,
  REQUIRED_PYC_FLAGS,
  bytecodeFailures,
  expectedCache,
  packagedPythonFiles,
  pycFlags,
} from "./package-bytecode.mjs";
import { BUNDLED_PROGRAM, ENTRY_TYPE, MAX_LISTED_PATHS } from "./package-constants.mjs";

const LIB = "lib/python3.12";
const TIMESTAMP = 0;
const UNCHECKED_HASH = 1;
/** 准备好的内置 Python 该有的样子：该编的都编了，不该编的两处（bin/、Tix）没有缓存。 */
const CLEAN = [
  "bin/python3",
  "bin/pdf2txt.py",
  "lib/Tix8.4.3/pref/WmDefault.py",
  `${LIB}/os.py`,
  `${LIB}/__pycache__/os.cpython-312.pyc`,
  `${LIB}/site-packages/docx/__init__.py`,
  `${LIB}/site-packages/docx/__pycache__/__init__.cpython-312.pyc`,
  `${LIB}/lib-dynload/_ssl.cpython-312-x86_64-linux-gnu.so`,
];

function header(flags) {
  const bytes = Buffer.alloc(PYC_HEADER_BYTES);
  bytes.writeUInt32LE(0x0a0d0dcb, 0);
  bytes.writeUInt32LE(flags, 4);
  return bytes;
}

/** 点了名的给指定的标志，其余都是合格的那一种。 */
function flagsWith(overrides = {}) {
  return (file) => (file in overrides ? overrides[file] : REQUIRED_PYC_FLAGS);
}

test("编的那一种和包检查认的标志是一对：checked-hash 是「按内容校验」加「核对源文件」两位", () => {
  assert.equal(INVALIDATION_MODE, "checked-hash");
  assert.equal(REQUIRED_PYC_FLAGS, 3);
});

test("标志取自 .pyc 头第 4 到 8 字节（小端）；不够一个头的长度就是读不出来", () => {
  assert.equal(pycFlags(header(REQUIRED_PYC_FLAGS)), REQUIRED_PYC_FLAGS);
  assert.equal(pycFlags(header(TIMESTAMP)), TIMESTAMP);
  assert.equal(pycFlags(Buffer.concat([header(UNCHECKED_HASH), Buffer.from("code")])), 1);
  assert.equal(pycFlags(header(REQUIRED_PYC_FLAGS).subarray(0, PYC_HEADER_BYTES - 1)), null);
  assert.equal(pycFlags(Buffer.alloc(0)), null);
});

test("缓存该在的位置：同目录的 __pycache__ 下，解释器标记跟着目录名里的版本走；别处的 .py 不要求", () => {
  assert.equal(expectedCache(`${LIB}/os.py`), `${LIB}/__pycache__/os.cpython-312.pyc`);
  assert.equal(
    expectedCache(`${LIB}/site-packages/docx/oxml/ns.py`),
    `${LIB}/site-packages/docx/oxml/__pycache__/ns.cpython-312.pyc`,
  );
  const dotted = expectedCache("lib/python3.9/a.b.py");
  assert.equal(dotted, "lib/python3.9/__pycache__/a.b.cpython-39.pyc");
  const newer = expectedCache("lib/python3.13/x.py");
  assert.equal(newer, "lib/python3.13/__pycache__/x.cpython-313.pyc");
  for (const other of [
    "bin/pdf2txt.py",
    "lib/Tix8.4.3/pref/WmDefault.py",
    "lib/python3/x.py",
    `${LIB}/os.pyi`,
    `${LIB}/__pycache__/os.cpython-312.pyc`,
    `x/${LIB}/os.py`,
  ]) {
    assert.equal(expectedCache(other), null, other);
  }
});

test("该编的都编了、都是按内容校验的那一种：通过", () => {
  assert.deepEqual(bytecodeFailures(CLEAN, flagsWith()), []);
  assert.deepEqual(bytecodeFailures([], flagsWith()), []);
});

test("第十轮的包的样子（缓存按时间校验）：报出来，说明是哪一种、要的是哪一种", () => {
  const stale = `${LIB}/__pycache__/os.cpython-312.pyc`;
  const failures = bytecodeFailures(CLEAN, flagsWith({ [stale]: TIMESTAMP }));
  assert.equal(failures.length, 1);
  assert.match(failures[0], /应为「按内容校验、每次核对源文件」/);
  assert.match(failures[0], /按时间校验/);
  assert.ok(failures[0].includes(stale));
  assert.ok(!failures[0].includes("docx"));
});

test("不合格的 .pyc 按是哪一种分开报；不认识的标志、读不出来的文件头也算不合格", () => {
  const files = [
    ...CLEAN,
    `${LIB}/a.py`,
    `${LIB}/__pycache__/a.cpython-312.pyc`,
    `${LIB}/b.py`,
    `${LIB}/__pycache__/b.cpython-312.pyc`,
    `${LIB}/c.py`,
    `${LIB}/__pycache__/c.cpython-312.pyc`,
  ];
  const failures = bytecodeFailures(
    files,
    flagsWith({
      [`${LIB}/__pycache__/a.cpython-312.pyc`]: UNCHECKED_HASH,
      [`${LIB}/__pycache__/b.cpython-312.pyc`]: 7,
      [`${LIB}/__pycache__/c.cpython-312.pyc`]: null,
    }),
  );
  assert.equal(failures.length, 3);
  assert.match(failures[0], /不核对源文件.*a\.cpython-312\.pyc/);
  assert.match(failures[1], /标志是 7.*b\.cpython-312\.pyc/);
  assert.match(failures[2], /文件头读不出来.*c\.cpython-312\.pyc/);
});

test(".pyc 不管在哪个子目录都查：bin/ 下、Tix 下、没有源文件的也一样", () => {
  const strays = [
    "bin/__pycache__/pdf2txt.cpython-312.pyc",
    "lib/Tix8.4.3/pref/__pycache__/WmDefault.cpython-312.pyc",
    `${LIB}/__pycache__/gone.cpython-312.pyc`,
  ];
  assert.deepEqual(bytecodeFailures([...CLEAN, ...strays], flagsWith()), []);
  const flags = Object.fromEntries(strays.map((file) => [file, TIMESTAMP]));
  const failures = bytecodeFailures([...CLEAN, ...strays], flagsWith(flags));
  assert.equal(failures.length, 1);
  for (const stray of strays) assert.ok(failures[0].includes(stray), stray);
});

test("旧缓存清掉了、新的没编：一个 .pyc 都没有也不能通过，报出没有缓存的源文件", () => {
  const sources = CLEAN.filter((file) => !file.endsWith(".pyc"));
  const failures = bytecodeFailures(sources, flagsWith());
  assert.equal(failures.length, 1);
  assert.match(failures[0], /没有字节码缓存/);
  assert.ok(failures[0].includes(`${LIB}/os.py`));
  assert.ok(failures[0].includes(`${LIB}/site-packages/docx/__init__.py`));
  // 不要求有缓存的两处不在里面。
  assert.ok(!failures[0].includes("pdf2txt") && !failures[0].includes("WmDefault"));
});

test("缓存放错了位置（和源文件同目录、别的解释器标记）不算有缓存", () => {
  const files = [
    `${LIB}/a.py`,
    `${LIB}/a.cpython-312.pyc`,
    `${LIB}/b.py`,
    `${LIB}/__pycache__/b.cpython-311.pyc`,
  ];
  const failures = bytecodeFailures(files, flagsWith());
  assert.equal(failures.length, 1);
  assert.ok(failures[0].includes(`${LIB}/a.py`) && failures[0].includes(`${LIB}/b.py`));
});

test("出错的文件很多时只列头几个，其余报个数", () => {
  const count = MAX_LISTED_PATHS + 3;
  const sources = Array.from({ length: count }, (_, index) => `${LIB}/m${index}.py`);
  const [uncached] = bytecodeFailures(sources, flagsWith());
  assert.ok(uncached.includes(`${LIB}/m${MAX_LISTED_PATHS - 1}.py`));
  assert.ok(!uncached.includes(`${LIB}/m${MAX_LISTED_PATHS}.py`));
  assert.ok(uncached.endsWith(`等 ${count} 个`));
  const caches = sources.map((file) => expectedCache(file));
  const [wrong] = bytecodeFailures([...sources, ...caches], () => TIMESTAMP);
  assert.ok(wrong.endsWith(`等 ${count} 个`));
});

test("包里属于内置 Python 的文件：只要普通文件，路径换成相对内置 Python 目录的；取 .pyc 的通配同一个目录", () => {
  assert.ok(BUNDLED_PROGRAM.PYTHON3.startsWith(`${PYTHON_INSTALL_DIR}/`));
  assert.equal(PACKAGED_PYC_GLOB, `${PYTHON_INSTALL_DIR.slice(1)}/*.pyc`);
  const entries = [
    { path: PYTHON_INSTALL_DIR, type: ENTRY_TYPE.DIR },
    { path: `${PYTHON_INSTALL_DIR}/${LIB}`, type: ENTRY_TYPE.DIR },
    { path: `${PYTHON_INSTALL_DIR}/${LIB}/os.py`, type: ENTRY_TYPE.FILE },
    { path: `${PYTHON_INSTALL_DIR}/${LIB}/__pycache__/os.cpython-312.pyc`, type: ENTRY_TYPE.FILE },
    { path: `${PYTHON_INSTALL_DIR}/bin/python`, type: ENTRY_TYPE.LINK },
    { path: BUNDLED_PROGRAM.NODE, type: ENTRY_TYPE.FILE },
    { path: `${PYTHON_INSTALL_DIR}-extra/x.py`, type: ENTRY_TYPE.FILE },
  ];
  assert.deepEqual(packagedPythonFiles(entries), [
    `${LIB}/os.py`,
    `${LIB}/__pycache__/os.cpython-312.pyc`,
  ]);
});
