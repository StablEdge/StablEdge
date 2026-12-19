import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  compileBytecode,
  compiledDir,
  listedPath,
  removeStaleCaches,
  run,
} from "./compile-bytecode.mjs";
import {
  INVALIDATION_MODE,
  PYC_HEADER_BYTES,
  REQUIRED_PYC_FLAGS,
  expectedCache,
} from "./package-bytecode.mjs";
import { pythonTree } from "./package-bytecode-io.mjs";
import { CHECK_EXIT, PERMISSION_MASK } from "./package-constants.mjs";

const WINDOWS = "win32";
const SKIP_NO_MODE_BITS = "当前系统没有同组、其他人这两组权限位";
const LIB = "lib/python3.12";
const TIMESTAMP = 0;
const SOURCES = [`${LIB}/os.py`, `${LIB}/site-packages/docx/__init__.py`];
/** 装库时留下的旧缓存（按时间校验）和不该编的两处。 */
const OLD_CACHES = [
  `${LIB}/site-packages/docx/__pycache__/__init__.cpython-312.pyc`,
  "bin/__pycache__/pdf2txt.cpython-312.pyc",
];
const NOT_COMPILED = ["bin/pdf2txt.py", "lib/Tix8.4.3/pref/WmDefault.py"];

function pyc(flags) {
  const bytes = Buffer.alloc(PYC_HEADER_BYTES + 4);
  bytes.writeUInt32LE(flags, 4);
  return bytes;
}

function put(root, relPath, content = "x") {
  const file = path.join(root, ...relPath.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

/** 一个假的内置 Python 目录：有 bin/python3、两个该编的源文件、旧缓存、不该编的两处。 */
function pythonDir(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "compile-bytecode-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "python");
  put(dir, "bin/python3");
  for (const file of [...SOURCES, ...NOT_COMPILED]) put(dir, file);
  for (const file of OLD_CACHES) put(dir, file, pyc(TIMESTAMP));
  return dir;
}

function relativeTo(dir, file) {
  return path.relative(dir, file).split(path.sep).join("/");
}

function absolute(dir, relPath) {
  return path.join(dir, ...relPath.split("/"));
}

/**
 * 代替内置 Python 的两种调用，记下各自被调用时看到的样子（seen.match、seen.compile，没调到的没有）：
 *   问「哪些缓存对得上」（-c）：标准输入每行「源文件<制表符>缓存」，答 matches(缓存的相对路径) 为真的那些行的行号；
 *   compileall：给标准输入里点到的每个源文件写一个 flags 那种的 .pyc。
 */
function fakePython(dir, flags, seen = {}, matches = () => true) {
  return (command, args, options) => {
    const lines = String(options.input).split("\n");
    if (args[0] === "-c") {
      seen.match = { command, args, options, lines };
      const stdout = lines
        .map((line, number) => ({ cache: relativeTo(dir, line.split("\t")[1]), number }))
        .filter(({ cache }) => matches(cache))
        .map(({ number }) => number)
        .join("\n");
      return { status: 0, stdout };
    }
    seen.compile = { command, args, options, lines, cachesAtCall: pythonTree(dir).flags.size };
    for (const file of lines) put(dir, expectedCache(relativeTo(dir, file)), pyc(flags));
    return { status: 0 };
  };
}

/** 一个文件现在的样子：编号和改动时刻。前后一样就是没被删了重写、也没被就地改写。 */
function snapshot(dir, relPath) {
  const stat = fs.statSync(absolute(dir, relPath), { bigint: true });
  return { ino: stat.ino, mtimeNs: stat.mtimeNs, size: stat.size };
}

test("头一回：旧缓存都是按时间校验的，不拿去问，全删掉再编；只编 lib/python<主.次>，bin/ 和 Tix 不编", (t) => {
  const dir = pythonDir(t);
  const seen = {};
  const result = compileBytecode(dir, fakePython(dir, REQUIRED_PYC_FLAGS, seen));
  assert.deepEqual(result, { kept: 0, removed: 2, compiled: 2 });
  assert.equal(seen.match, undefined);
  assert.equal(seen.compile.cachesAtCall, 0);
  assert.equal(seen.compile.command, path.join(dir, "bin", "python3"));
  assert.deepEqual(seen.compile.lines.sort(), SOURCES.map((file) => absolute(dir, file)).sort());
  const { args, options } = seen.compile;
  assert.equal(args[args.indexOf("--invalidation-mode") + 1], INVALIDATION_MODE);
  assert.deepEqual(args.slice(0, 2), ["-m", "compileall"]);
  assert.deepEqual(args.slice(-2), ["-i", "-"]);
  assert.equal(options.env.PYTHONDONTWRITEBYTECODE, "1");
  assert.equal(options.env.PYTHONNOUSERSITE, "1");
  assert.equal(options.env.PYTHONUTF8, "1");
  assert.deepEqual(
    [...pythonTree(dir).flags.keys()].sort(),
    SOURCES.map((file) => expectedCache(file)).sort(),
  );
  // 不该编的目录里的旧缓存连目录一起没了。
  assert.equal(fs.existsSync(absolute(dir, "bin/__pycache__")), false);
});

test("再出一回包、源文件没变：缓存都对得上，不起 compileall，一个文件也不删不写", (t) => {
  const dir = pythonDir(t);
  compileBytecode(dir, fakePython(dir, REQUIRED_PYC_FLAGS));
  const caches = SOURCES.map((file) => expectedCache(file));
  const before = caches.map((cache) => snapshot(dir, cache));
  const seen = {};
  const result = compileBytecode(dir, fakePython(dir, REQUIRED_PYC_FLAGS, seen));
  assert.deepEqual(result, { kept: 2, removed: 0, compiled: 0 });
  assert.equal(seen.compile, undefined);
  assert.deepEqual(
    caches.map((cache) => snapshot(dir, cache)),
    before,
  );
  // 问的时候每行是「源文件<制表符>它的缓存」，都是绝对路径；这个进程自己也不许写缓存。
  assert.deepEqual(
    seen.match.lines.sort(),
    SOURCES.map((file) => `${absolute(dir, file)}\t${absolute(dir, expectedCache(file))}`).sort(),
  );
  assert.equal(seen.match.args.length, 2);
  assert.match(seen.match.args[1], /importlib\.util\.source_hash/);
  assert.equal(seen.match.options.env.PYTHONDONTWRITEBYTECODE, "1");
});

test("只有一个源文件变了：只删、只编它的缓存，另一个缓存原样不动", (t) => {
  const dir = pythonDir(t);
  compileBytecode(dir, fakePython(dir, REQUIRED_PYC_FLAGS));
  const [changed, same] = SOURCES;
  const before = snapshot(dir, expectedCache(same));
  const seen = {};
  const matches = (cache) => cache !== expectedCache(changed);
  const result = compileBytecode(dir, fakePython(dir, REQUIRED_PYC_FLAGS, seen, matches));
  assert.deepEqual(result, { kept: 1, removed: 1, compiled: 1 });
  assert.deepEqual(seen.compile.lines, [absolute(dir, changed)]);
  assert.equal(seen.compile.cachesAtCall, 1);
  assert.deepEqual(snapshot(dir, expectedCache(same)), before);
});

test("源文件已经没有的缓存、不该编的目录里的缓存：是要的那一种也删，不拿去问", (t) => {
  const dir = pythonDir(t);
  compileBytecode(dir, fakePython(dir, REQUIRED_PYC_FLAGS));
  const orphan = `${LIB}/__pycache__/gone.cpython-312.pyc`;
  put(dir, orphan, pyc(REQUIRED_PYC_FLAGS));
  put(dir, OLD_CACHES[1], pyc(REQUIRED_PYC_FLAGS));
  const seen = {};
  const result = compileBytecode(dir, fakePython(dir, REQUIRED_PYC_FLAGS, seen));
  assert.deepEqual(result, { kept: 2, removed: 2, compiled: 0 });
  assert.equal(seen.match.lines.length, SOURCES.length);
  assert.equal(fs.existsSync(absolute(dir, orphan)), false);
  assert.equal(fs.existsSync(absolute(dir, "bin/__pycache__")), false);
});

test("问「哪些缓存对得上」没问成，或者答的不是行号：失败，而且什么都不删、不编", (t) => {
  const dir = pythonDir(t);
  compileBytecode(dir, fakePython(dir, REQUIRED_PYC_FLAGS));
  const count = pythonTree(dir).flags.size;
  const answers = [
    [{ status: 1, stdout: "" }, /没问成（退出码 1）/],
    [{ status: null, error: new Error("spawn ETIMEDOUT") }, /ETIMEDOUT/],
    [{ status: 0, stdout: "0\nTraceback" }, /不是 2 以内的行号/],
    [{ status: 0, stdout: "2" }, /不是 2 以内的行号/],
  ];
  for (const [answer, message] of answers) {
    const spawn = (command, args) => {
      assert.equal(args[0], "-c", "不该走到编这一步");
      return answer;
    };
    assert.throws(
      () => compileBytecode(dir, spawn),
      (err) => err.code === CHECK_EXIT.FAILED && message.test(err.message),
    );
    assert.equal(pythonTree(dir).flags.size, count);
  }
});

test("一行一个地交给 Python 的路径：带换行、制表符或两头有空白的不收", () => {
  assert.equal(
    listedPath("/src/python/lib/python3.12/a b.py"),
    "/src/python/lib/python3.12/a b.py",
  );
  for (const bad of ["/a\nb.py", "/a\tb.py", "/a\rb.py", "/a.py ", " /a.py"]) {
    assert.throws(
      () => listedPath(bad),
      (err) => err.code === CHECK_EXIT.FAILED,
    );
  }
});

test("编出来的不是按内容校验的那一种：失败，不当成编好了", (t) => {
  const dir = pythonDir(t);
  assert.throws(
    () => compileBytecode(dir, fakePython(dir, TIMESTAMP)),
    (err) => err.code === CHECK_EXIT.FAILED && /按时间校验/.test(err.message),
  );
});

test("compileall 说成功了却没写出缓存：失败，报出没有缓存的源文件", (t) => {
  const dir = pythonDir(t);
  assert.throws(
    () => compileBytecode(dir, () => ({ status: 0 })),
    (err) => err.code === CHECK_EXIT.FAILED && /没有字节码缓存.*os\.py/.test(err.message),
  );
});

test("compileall 退出码不是 0，或者根本没起来：失败", (t) => {
  const dir = pythonDir(t);
  assert.throws(
    () => compileBytecode(dir, () => ({ status: 1 })),
    (err) => err.code === CHECK_EXIT.FAILED && /退出码 1/.test(err.message),
  );
  assert.throws(
    () => compileBytecode(dir, () => ({ status: null, error: new Error("spawn ETIMEDOUT") })),
    (err) => err.code === CHECK_EXIT.FAILED && /ETIMEDOUT/.test(err.message),
  );
});

test("目录里没有 bin/python3（目录给错了）：失败，而且什么都不删", (t) => {
  const dir = pythonDir(t);
  fs.rmSync(path.join(dir, "bin", "python3"));
  const spawn = () => assert.fail("不该走到编这一步");
  assert.throws(() => compileBytecode(dir, spawn), /内置 Python 没准备好，或者目录给错了/);
  assert.equal(pythonTree(dir).flags.size, OLD_CACHES.length);
});

test("lib/ 下没有 python<主.次>，或者有两个：失败，而且什么都不删", (t) => {
  const dir = pythonDir(t);
  put(dir, "lib/python3.13/os.py");
  const spawn = () => assert.fail("不该走到编这一步");
  assert.throws(() => compileBytecode(dir, spawn), /现在有 python3\.12、python3\.13/);
  assert.equal(pythonTree(dir).flags.size, OLD_CACHES.length);
  fs.rmSync(path.join(dir, "lib", "python3.12"), { recursive: true });
  fs.rmSync(path.join(dir, "lib", "python3.13"), { recursive: true });
  assert.throws(() => compiledDir(dir), /一个都没有/);
  // 名字像但不是目录的、不带次版本号的都不算。
  put(dir, "lib/python3.14");
  put(dir, "lib/python3/os.py");
  assert.throws(() => compiledDir(dir), /一个都没有/);
});

test("删缓存只动 __pycache__ 目录里的东西，返回删了几个；点名留下的留下，源文件和别的文件不动", (t) => {
  const dir = pythonDir(t);
  const keep = `${LIB}/__pycache__/os.cpython-312.pyc`;
  put(dir, keep, pyc(REQUIRED_PYC_FLAGS));
  // 同一个目录里不留的（带优化级别的缓存、不是缓存的文件、套在里面的目录）都删。
  put(dir, `${LIB}/__pycache__/os.cpython-312.opt-1.pyc`, pyc(REQUIRED_PYC_FLAGS));
  put(dir, `${LIB}/__pycache__/notes.txt`);
  put(dir, `${LIB}/__pycache__/__pycache__/inner.cpython-312.pyc`, pyc(TIMESTAMP));
  assert.equal(removeStaleCaches(dir, new Set([keep])), 5);
  assert.equal(removeStaleCaches(dir, new Set([keep])), 0);
  assert.deepEqual(
    pythonTree(dir).files.sort(),
    ["bin/python3", keep, ...SOURCES, ...NOT_COMPILED].sort(),
  );
  assert.equal(fs.existsSync(absolute(dir, `${LIB}/site-packages/docx/__pycache__`)), false);
  assert.equal(removeStaleCaches(dir), 1);
  assert.equal(fs.existsSync(absolute(dir, `${LIB}/__pycache__`)), false);
});

test(
  "新建的缓存目录和文件带着同组可写时（构建机 umask 是 002）：编完去掉",
  { skip: process.platform === WINDOWS ? SKIP_NO_MODE_BITS : false },
  (t) => {
    const dir = pythonDir(t);
    const compile = fakePython(dir, REQUIRED_PYC_FLAGS);
    const cache = path.join(dir, ...expectedCache(SOURCES[0]).split("/"));
    compileBytecode(dir, (...call) => {
      const result = compile(...call);
      fs.chmodSync(cache, 0o664);
      fs.chmodSync(path.dirname(cache), 0o775);
      return result;
    });
    assert.equal(fs.statSync(cache).mode & PERMISSION_MASK, 0o644);
    assert.equal(fs.statSync(path.dirname(cache)).mode & PERMISSION_MASK, 0o755);
  },
);

test("读一棵目录里每个 .pyc 的头：截断的读成 null，目录不存在就是什么都没有", (t) => {
  const dir = pythonDir(t);
  put(dir, `${LIB}/__pycache__/os.cpython-312.pyc`, pyc(REQUIRED_PYC_FLAGS));
  put(dir, `${LIB}/__pycache__/cut.cpython-312.pyc`, Buffer.alloc(PYC_HEADER_BYTES - 1));
  const { flags } = pythonTree(dir);
  assert.equal(flags.get(`${LIB}/__pycache__/os.cpython-312.pyc`), REQUIRED_PYC_FLAGS);
  assert.equal(flags.get(`${LIB}/__pycache__/cut.cpython-312.pyc`), null);
  assert.equal(flags.get(OLD_CACHES[0]), TIMESTAMP);
  assert.deepEqual(pythonTree(path.join(dir, "nowhere")), { files: [], flags: new Map() });
});

test("命令行：不是 Linux 不跑，参数不认识报用法", () => {
  assert.throws(
    () => run([], WINDOWS),
    (err) => err.code === CHECK_EXIT.UNSUPPORTED_PLATFORM,
  );
  assert.throws(
    () => run(["--nope"], "linux"),
    (err) => err.code === CHECK_EXIT.USAGE,
  );
  assert.equal(run(["--help"], WINDOWS), CHECK_EXIT.OK);
});
