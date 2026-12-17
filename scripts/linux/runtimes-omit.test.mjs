import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { AFTER_FREEZE_OMIT_RULES, EXIT, OMIT_RULES, RUNTIME_NAMES } from "./runtimes-constants.mjs";
import { listEntries, omitFiles, planOmit, stillPresent } from "./runtimes-omit.mjs";

const CRYPT_SO = "lib/python3.12/lib-dynload/_crypt.cpython-312-x86_64-linux-gnu.so";
/** 瘦身-8：解释器的共享库和转给它的空壳。 */
const LIBPYTHON = "lib/libpython3.12.so.1.0";
const LIBPYTHON_SHIM = "lib/libpython3.so";
/** Python 两张表按顺序去掉的三个：准备运行时时去掉 _crypt，冻结之后去掉另两个。 */
const OMITTED = [CRYPT_SO, LIBPYTHON, LIBPYTHON_SHIM];
/** 两张表合起来的 Python 规则：大部分用例拿它测 planOmit、omitFiles 的通用行为。 */
const PYTHON_RULES = [...OMIT_RULES.python, ...AFTER_FREEZE_OMIT_RULES.python];
const DYNLOAD_KEEPER = "lib/python3.12/lib-dynload/.empty";
/** 上游 Python 包里名字和要去掉的沾边、但必须留下的文件。 */
const LOOKALIKES = [
  "lib/python3.12/crypt.py",
  "lib/python3.12/__pycache__/crypt.cpython-312.pyc",
  "lib/python3.12/site-packages/pypdf/_crypt_providers/_cryptography.py",
  "lib/python3.12/site-packages/_cffi_backend.cpython-312-x86_64-linux-gnu.so",
  "lib/python3.12/site-packages/cryptography/hazmat/bindings/_rust.abi3.so",
  "lib/python3.12/config-3.12-x86_64-linux-gnu/libpython3.12.a",
  "lib/libpython3.12.so.1.0.bak",
  "lib/pkgconfig/python3.pc",
  "bin/python3",
];
const PYTHON_FILES = [...OMITTED, DYNLOAD_KEEPER, ...LOOKALIKES];
const sorted = (paths) => [...paths].sort();

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "runtimes-omit-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function at(root, rel) {
  return path.join(root, ...rel.split("/"));
}

function makeTree(root, relPaths) {
  for (const rel of relPaths) {
    fs.mkdirSync(path.dirname(at(root, rel)), { recursive: true });
    fs.writeFileSync(at(root, rel), rel);
  }
}

function pathsOf(root) {
  return listEntries(root).map((entry) => entry.relPath);
}

function asEntries(relPaths) {
  return relPaths.map((relPath) => ({ relPath, regular: true }));
}

function assertOmitFailed(err) {
  return err?.name === "PrepareError" && err.code === EXIT.OMIT_FAILED;
}

test("去除清单：两张表里每样运行时都有一项，每条都写了去掉的是什么、为什么", () => {
  for (const table of [OMIT_RULES, AFTER_FREEZE_OMIT_RULES]) {
    assert.deepEqual(Object.keys(table).sort(), [...RUNTIME_NAMES].sort());
  }
  for (const rule of [OMIT_RULES, AFTER_FREEZE_OMIT_RULES].flatMap((t) =>
    Object.values(t).flat(),
  )) {
    assert.ok(rule.match instanceof RegExp);
    assert.ok(rule.what.trim().length > 0);
    assert.ok(rule.why.trim().length > 0);
  }
});

test("Python 的清单只对 _crypt 扩展模块和解释器的共享库、它的空壳，换小版本、换架构照样对得上；名字沾边的都不对", () => {
  const rules = PYTHON_RULES;
  const hit = (relPath) => rules.some((rule) => rule.match.test(relPath));
  for (const relPath of OMITTED) assert.ok(hit(relPath), relPath);
  assert.ok(hit("lib/python3.13/lib-dynload/_crypt.cpython-313-aarch64-linux-gnu.so"));
  assert.ok(hit("lib/libpython3.13.so.1.0"));
  for (const relPath of [...LOOKALIKES, DYNLOAD_KEEPER]) assert.ok(!hit(relPath), relPath);
  assert.ok(!hit(`site-packages/${CRYPT_SO}`), "只认从目标目录顶上数起的那一个");
});

test("解释器的共享库留到冻结之后才去掉：准备运行时那张表不碰它（PyInstaller 要它）", () => {
  const early = (relPath) => OMIT_RULES.python.some((rule) => rule.match.test(relPath));
  const late = (relPath) => AFTER_FREEZE_OMIT_RULES.python.some((rule) => rule.match.test(relPath));
  assert.ok(early(CRYPT_SO) && !late(CRYPT_SO));
  for (const relPath of [LIBPYTHON, LIBPYTHON_SHIM]) {
    assert.ok(!early(relPath) && late(relPath), relPath);
  }
});

test("planOmit：正好对上一个才删；对不上、对上多个、不是普通文件、删完目录变空都报出来", () => {
  const rules = PYTHON_RULES;
  assert.deepEqual(planOmit(rules, asEntries(PYTHON_FILES)), { omit: OMITTED, problems: [] });

  const missing = planOmit(rules, asEntries([DYNLOAD_KEEPER, ...LOOKALIKES]));
  assert.deepEqual(missing.omit, []);
  assert.match(missing.problems.join("\n"), /没有对得上的文件/);

  const second = "lib/python3.11/lib-dynload/_crypt.cpython-311-x86_64-linux-gnu.so";
  const twice = planOmit(
    rules,
    asEntries([...PYTHON_FILES, second, "lib/python3.11/lib-dynload/.empty"]),
  );
  // 对不上的那一条不删；别的条目照样列出来，由 omitFiles 见到有问题整体拒绝。
  assert.deepEqual(twice.omit, [LIBPYTHON, LIBPYTHON_SHIM]);
  assert.match(twice.problems.join("\n"), /对上了 2 个/);

  const link = planOmit(rules, [
    { relPath: CRYPT_SO, regular: false },
    ...asEntries([DYNLOAD_KEEPER]),
  ]);
  assert.deepEqual(link.omit, []);
  assert.match(link.problems.join("\n"), /不是普通文件/);

  const alone = planOmit(rules, asEntries([...OMITTED, ...LOOKALIKES]));
  assert.match(alone.problems.join("\n"), /lib\/python3\.12\/lib-dynload 就空了/);
  // 顶层一个文件都不剩、子目录里还有的（真实的 Python 包里 lib/ 就是这样）不算空。
  const topless = planOmit(rules, asEntries([...OMITTED, DYNLOAD_KEEPER, "lib/tcl8.6/init.tcl"]));
  assert.deepEqual(topless, { omit: OMITTED, problems: [] });
  const bare = planOmit(rules.slice(1), asEntries([LIBPYTHON, LIBPYTHON_SHIM, "bin/python3"]));
  assert.match(bare.problems.join("\n"), /去掉之后目录 lib 就空了/);

  const same = { what: "同一个文件写了两遍", match: rules[0].match, why: "测试" };
  const doubled = planOmit([...rules, same], asEntries(PYTHON_FILES));
  assert.match(doubled.problems.join("\n"), /已经被前面一条对上了/);
  assert.deepEqual(planOmit([], asEntries(PYTHON_FILES)), { omit: [], problems: [] });
});

test("omitFiles：清单里的删掉，清单外的一个不少，内容也不变；再跑一遍因为对不上而失败", (t) => {
  const root = path.join(tempDir(t), "python");
  makeTree(root, PYTHON_FILES);
  const before = pathsOf(root);
  assert.deepEqual(stillPresent("python", root, PYTHON_RULES), sorted(OMITTED));
  // 不给表时是准备运行时那一张：只管 _crypt。
  assert.deepEqual(stillPresent("python", root), [CRYPT_SO]);

  assert.deepEqual(omitFiles("python", root, PYTHON_RULES), OMITTED);

  assert.deepEqual(
    pathsOf(root),
    before.filter((relPath) => !OMITTED.includes(relPath)),
  );
  for (const rel of OMITTED) assert.ok(!fs.existsSync(at(root, rel)), rel);
  for (const rel of [DYNLOAD_KEEPER, ...LOOKALIKES]) {
    assert.equal(fs.readFileSync(at(root, rel), "utf-8"), rel, rel);
  }
  assert.deepEqual(stillPresent("python", root, PYTHON_RULES), []);
  assert.throws(() => omitFiles("python", root, PYTHON_RULES), assertOmitFailed);
});

test("omitFiles：两张表先后各删各的；准备运行时那一步删完，解释器的共享库还在", (t) => {
  const root = path.join(tempDir(t), "python");
  makeTree(root, PYTHON_FILES);
  assert.deepEqual(omitFiles("python", root), [CRYPT_SO]);
  for (const rel of [LIBPYTHON, LIBPYTHON_SHIM]) assert.ok(fs.existsSync(at(root, rel)), rel);
  assert.deepEqual(omitFiles("python", root, AFTER_FREEZE_OMIT_RULES.python), [
    LIBPYTHON,
    LIBPYTHON_SHIM,
  ]);
  assert.deepEqual(stillPresent("python", root, PYTHON_RULES), []);
});

test("omitFiles：对不上时一个文件都不删", (t) => {
  const root = path.join(tempDir(t), "python");
  // lib-dynload 里只有 _crypt：删了目录就空了，整体拒绝。
  makeTree(root, [...OMITTED, ...LOOKALIKES]);
  const before = pathsOf(root);
  assert.throws(() => omitFiles("python", root, PYTHON_RULES), assertOmitFailed);
  assert.deepEqual(pathsOf(root), before);
});

test("omitFiles：清单是空的就不看目录，目录不存在也不报错", (t) => {
  const missing = path.join(tempDir(t), "not-there");
  assert.deepEqual(omitFiles("node", missing), []);
  assert.deepEqual(omitFiles("ripgrep", missing), []);
});

test("listEntries：不列目录，符号链接算一个条目但不跟进去", (t) => {
  const base = tempDir(t);
  const root = path.join(base, "tree");
  makeTree(root, ["a/one.txt", "b.txt"]);
  makeTree(path.join(base, "outside"), ["hidden.txt"]);
  fs.mkdirSync(path.join(root, "empty-dir"));
  try {
    fs.symlinkSync(path.join(base, "outside"), path.join(root, "link"));
  } catch {
    t.skip("当前环境不能建符号链接");
    return;
  }
  assert.deepEqual(listEntries(root), [
    { relPath: "a/one.txt", regular: true },
    { relPath: "b.txt", regular: true },
    { relPath: "link", regular: false },
  ]);
});
