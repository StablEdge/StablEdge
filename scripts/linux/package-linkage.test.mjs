/** 装后「要的库、要的符号都找得到」这一项的判定：哪些行算问题、扩展模块怎么查、一批结果怎么合成一句。 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  BUNDLED_PROGRAM,
  INSTALL_PREFIX,
  MAIN_PROGRAM,
  MAX_LISTED_PATHS,
} from "./package-constants.mjs";
import {
  INTERPRETER_PROGRAM,
  LDD_COMMAND,
  LDD_RESOLVE_FLAG,
  bundledLinkage,
  linkageProbe,
  linkageProblems,
  providedSymbols,
} from "./package-linkage.mjs";

const ROOT = "/x";
/** 解释器程序导出的符号（样本）。 */
const INTERPRETER_SYMBOLS = new Set(["PyExc_ValueError", "PyLong_FromLong"]);
const EXTENSION = `${INSTALL_PREFIX}/python/lib/python3.12/site-packages/PIL/_imaging.cpython-312-x86_64-linux-gnu.so`;
const RESOLVED = "\tlibasound.so.2 => /lib/x86_64-linux-gnu/libasound.so.2 (0x00007e162f0f6000)";
/** 库在、符号不在时 ldd -r 打的行（11-21 拿一个空壳的声卡库顶替真库实测，退出码是 0，不带 -r 时一行都不报）。 */
const UNDEFINED = `undefined symbol: snd_pcm_readi, version ALSA_0.9\t(${MAIN_PROGRAM})`;
const NO_VERSION = `${MAIN_PROGRAM}: /x/libasound.so.2: no version information available (required by ${MAIN_PROGRAM})`;

test("库都在、符号都解得了：没有问题；ldd 的权限提醒不算问题", () => {
  const warning = "ldd: warning: you do not have execution permission for `/x/lib.so'";
  assert.deepEqual(linkageProblems({ ok: true, output: `${warning}\n${RESOLVED}\n` }), []);
  assert.deepEqual(linkageProblems({ ok: true, output: "\tstatically linked" }), []);
});

test("库在但缺符号、缺库、库的版本不够，各自原样报出来；同一行只报一次", () => {
  const missing = "\tlibdbus-1.so.3 => not found";
  const tooOld = `${MAIN_PROGRAM}: /lib/x86_64-linux-gnu/libc.so.6: version \`GLIBC_2.38' not found`;
  const output = [NO_VERSION, RESOLVED, UNDEFINED, missing, UNDEFINED, tooOld].join("\r\n");
  assert.deepEqual(linkageProblems({ ok: true, output }), [
    `undefined symbol: snd_pcm_readi, version ALSA_0.9 (${MAIN_PROGRAM})`,
    "libdbus-1.so.3 => not found",
    tooOld,
  ]);
  // 有的系统上缺符号时 ldd 以非 0 退出：照样只报那几行，不把第一行也算进去。
  assert.equal(
    linkageProblems({ ok: false, output: `exit=1 ${RESOLVED}\n${UNDEFINED}` }).length,
    1,
  );
});

test("ldd 自己没跑成又说不出缺什么：第一行当成一项，不当成没问题", () => {
  assert.deepEqual(linkageProblems({ ok: false, output: "spawnSync ldd ENOENT" }), [
    "spawnSync ldd ENOENT",
  ]);
  assert.deepEqual(linkageProblems({ ok: false, output: "exit=1 \tnot a dynamic executable\n" }), [
    "exit=1 not a dynamic executable",
  ]);
});

test("怎么查：都用 ldd -r，路径接在根目录后面，不加环境变量", () => {
  assert.deepEqual(linkageProbe(ROOT, MAIN_PROGRAM), {
    command: LDD_COMMAND,
    args: [LDD_RESOLVE_FLAG, `${ROOT}${MAIN_PROGRAM}`],
    env: {},
  });
  assert.deepEqual(linkageProbe("/", EXTENSION).args, [LDD_RESOLVE_FLAG, EXTENSION]);
});

test("扩展模块缺的符号拿解释器程序导出的表对：对得上的放过，对不上的和缺库照报；别的文件不对", () => {
  assert.equal(INTERPRETER_PROGRAM, BUNDLED_PROGRAM.PYTHON3);
  assert.equal(providedSymbols(EXTENSION, INTERPRETER_SYMBOLS), INTERPRETER_SYMBOLS);
  // 解释器程序自己、别的目录下的库、主程序，都不对。
  for (const file of [INTERPRETER_PROGRAM, `${INSTALL_PREFIX}/node/lib/x.so`, MAIN_PROGRAM]) {
    assert.equal(providedSymbols(file, INTERPRETER_SYMBOLS), null, file);
  }
  const fromInterpreter = `undefined symbol: PyExc_ValueError\t(${ROOT}${EXTENSION})`;
  const really = `undefined symbol: TIFFOpen, version LIBTIFF_4.0\t(${ROOT}${EXTENSION})`;
  const missing = "\tlibtiff.so.6 => not found";
  const output = [RESOLVED, fromInterpreter, really, missing].join("\n");
  assert.deepEqual(linkageProblems({ ok: true, output }, INTERPRETER_SYMBOLS), [
    `undefined symbol: TIFFOpen, version LIBTIFF_4.0 (${ROOT}${EXTENSION})`,
    "libtiff.so.6 => not found",
  ]);
  // 不给表就一条不放。
  assert.equal(linkageProblems({ ok: true, output }).length, 3);
  // 缺的全是解释器给的、ldd 又以非 0 退出：算没问题，不把第一行当成一项。
  assert.deepEqual(
    linkageProblems(
      { ok: false, output: `exit=1 ${RESOLVED}\n${fromInterpreter}` },
      INTERPRETER_SYMBOLS,
    ),
    [],
  );
});

test("一批结果合成一句：全过时报个数；有问题时逐个文件报第一处和总数，只列前几个", () => {
  const clean = (name) => ({ file: `${INSTALL_PREFIX}/${name}`, problems: [] });
  const passed = bundledLinkage([clean("node/bin/node"), clean("ffmpeg/ffmpeg")], 6, []);
  assert.deepEqual(passed, {
    ok: true,
    detail: "2 个程序和库不缺库、不缺符号（另有 6 个纯静态的不用查）",
  });
  const broken = {
    file: EXTENSION,
    problems: ["libtiff.so.6 => not found", "undefined symbol: x"],
  };
  const one = bundledLinkage([clean("node/bin/node"), broken], 0, []);
  assert.equal(one.ok, false);
  assert.equal(one.detail, `${EXTENSION}：libtiff.so.6 => not found（共 2 处）`);
  const many = Array.from({ length: MAX_LISTED_PATHS + 2 }, (_, index) => ({
    file: `${INSTALL_PREFIX}/lib${index}.so`,
    problems: ["undefined symbol: y"],
  }));
  const listed = bundledLinkage(many, 0, []);
  assert.equal(listed.detail.split("；").length, MAX_LISTED_PATHS + 1);
  assert.match(listed.detail, /；另有 2 项$/);
  assert.ok(!listed.detail.includes("共"));
});

test("没法查的也算不合格：读不出来的文件、解释器库不在、一个要查的都没找到", () => {
  const unreadable = bundledLinkage([{ file: EXTENSION, problems: [] }], 0, [
    "python/lib/broken.so：ELF 文件不完整或已损坏",
  ]);
  assert.deepEqual(unreadable, {
    ok: false,
    detail: "python/lib/broken.so：ELF 文件不完整或已损坏",
  });
  const empty = bundledLinkage([], 3, []);
  assert.equal(empty.ok, false);
  assert.match(empty.detail, /一个动态链接的程序或库都没找到/);
});
