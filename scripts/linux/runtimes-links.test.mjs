import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { EXIT, KEEP_LINK_MAX_BYTES, LINK_OP, LINK_RULES } from "./runtimes-constants.mjs";
import { findLinkRule, fixLinks, launcherScript, listLinks } from "./runtimes-links.mjs";

const SKIP_NO_SYMLINK = "当前环境不能建符号链接";
const NPM_CLI_REL = "../lib/node_modules/npm/bin/npm-cli.js";
const NPX_CLI_REL = "../lib/node_modules/npm/bin/npx-cli.js";

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "runtimes-links-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function assertCode(code) {
  return (err) => err?.name === "PrepareError" && err.code === code;
}

function at(root, rel) {
  return path.join(root, ...rel.split("/"));
}

/** 按上游包的样子搭一个带链接的目录；建不了符号链接（Windows 无权限）时返回 false。 */
function makeTree(root, { files = {}, links = {} }) {
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(at(root, rel)), { recursive: true });
    fs.writeFileSync(at(root, rel), content, { mode: 0o755 });
  }
  try {
    for (const [rel, target] of Object.entries(links)) {
      fs.mkdirSync(path.dirname(at(root, rel)), { recursive: true });
      fs.symlinkSync(target, at(root, rel));
    }
  } catch {
    return false;
  }
  return true;
}

const PYTHON_TREE = {
  files: {
    "bin/python3.12": "REAL-PYTHON",
    "bin/idle3.12": "idle",
    "lib/libpython3.12.so.1.0": "REAL-LIB",
    "lib/pkgconfig/python-3.12.pc": "pc",
    "share/terminfo/x/xterm": "ti",
  },
  links: {
    "bin/python3": "python3.12",
    "bin/python": "python3.12",
    "bin/idle3": "idle3.12",
    "lib/libpython3.12.so": "libpython3.12.so.1.0",
    "lib/pkgconfig/python3.pc": "python-3.12.pc",
    "share/terminfo/x/xterm-color": "xterm",
  },
};

test("链接规则：上游包里已知的链接都有规则，没见过的没有", () => {
  const python = LINK_RULES.python;
  assert.equal(findLinkRule(python, "bin/python3").op, LINK_OP.PROMOTE);
  assert.equal(findLinkRule(python, "bin/python").op, LINK_OP.LAUNCHER);
  assert.equal(findLinkRule(python, "lib/libpython3.12.so").op, LINK_OP.DROP);
  assert.equal(findLinkRule(python, "lib/libpython3.13.so").op, LINK_OP.DROP);
  assert.equal(findLinkRule(python, "lib/libpython3.12.so.1.0"), null);
  assert.equal(findLinkRule(python, "lib/libpython3.so"), null);
  assert.equal(findLinkRule(python, "share/terminfo/x/xterm-color").op, LINK_OP.KEEP);
  assert.equal(findLinkRule(python, "lib/python3.12/site-packages/a/b.so"), null);
  for (const name of ["npm", "npx", "corepack"]) {
    const rule = findLinkRule(LINK_RULES.node, `bin/${name}`);
    assert.equal(rule.op, LINK_OP.LAUNCHER, name);
    assert.equal(rule.passTarget, true, name);
  }
  assert.equal(findLinkRule(LINK_RULES.node, "bin/node"), null);
  assert.equal(findLinkRule(LINK_RULES.ripgrep, "rg"), null);
});

test("启动脚本按自身真实位置找程序，路径含特殊字符时拒绝生成", () => {
  const plain = launcherScript("python3");
  assert.ok(plain.startsWith("#!/bin/sh\n"));
  assert.ok(plain.includes('realpath -- "$0"'));
  assert.ok(plain.endsWith('exec "$here/python3" "$@"\n'));
  const npm = launcherScript("node", "../lib/npm-cli.js");
  assert.ok(npm.endsWith('exec "$here/node" "$here/../lib/npm-cli.js" "$@"\n'));
  for (const bad of ['a"b', "a b", "a$b", "a`b", "a\\b", ""]) {
    assert.throws(() => launcherScript(bad), assertCode(EXIT.LINK_FIX_FAILED), bad);
    assert.throws(() => launcherScript("node", bad), assertCode(EXIT.LINK_FIX_FAILED), bad);
  }
});

test("python：python3 成为真程序，python 和带版本号的名字换成启动脚本，开发用的库链接删掉", (t) => {
  const root = tempDir(t);
  if (!makeTree(root, PYTHON_TREE)) {
    t.skip(SKIP_NO_SYMLINK);
    return;
  }
  const done = fixLinks("python", root);
  assert.deepEqual(done[LINK_OP.PROMOTE], ["bin/python3"]);
  assert.deepEqual(done[LINK_OP.LAUNCHER], ["bin/python"]);
  assert.deepEqual(done[LINK_OP.DROP], ["lib/libpython3.12.so"]);
  assert.equal(done[LINK_OP.KEEP].length, 3);

  assert.equal(fs.lstatSync(at(root, "bin/python3")).isFile(), true);
  assert.equal(fs.readFileSync(at(root, "bin/python3"), "utf-8"), "REAL-PYTHON");
  for (const rel of ["bin/python", "bin/python3.12"]) {
    assert.equal(fs.lstatSync(at(root, rel)).isFile(), true, rel);
    assert.equal(fs.readFileSync(at(root, rel), "utf-8"), launcherScript("python3"), rel);
  }
  assert.equal(fs.existsSync(at(root, "lib/libpython3.12.so")), false);
  assert.equal(fs.readFileSync(at(root, "lib/libpython3.12.so.1.0"), "utf-8"), "REAL-LIB");
  assert.deepEqual(listLinks(root), [
    "bin/idle3",
    "lib/pkgconfig/python3.pc",
    "share/terminfo/x/xterm-color",
  ]);

  const again = fixLinks("python", root);
  assert.deepEqual(again[LINK_OP.PROMOTE], [], "再跑一遍不应再改任何东西");
  assert.deepEqual(again[LINK_OP.LAUNCHER], []);
  assert.deepEqual(again[LINK_OP.DROP], []);
});

test("node：npm、npx 换成用同目录 node 的启动脚本，原脚本不动", (t) => {
  const root = tempDir(t);
  const tree = {
    files: {
      "bin/node": "NODE",
      "lib/node_modules/npm/bin/npm-cli.js": "npm-cli",
      "lib/node_modules/npm/bin/npx-cli.js": "npx-cli",
    },
    links: { "bin/npm": NPM_CLI_REL, "bin/npx": NPX_CLI_REL },
  };
  if (!makeTree(root, tree)) {
    t.skip(SKIP_NO_SYMLINK);
    return;
  }
  const done = fixLinks("node", root);
  assert.deepEqual(done[LINK_OP.LAUNCHER], ["bin/npm", "bin/npx"]);
  assert.deepEqual(listLinks(root), []);
  assert.equal(fs.readFileSync(at(root, "bin/npm"), "utf-8"), launcherScript("node", NPM_CLI_REL));
  assert.equal(fs.readFileSync(at(root, "bin/npx"), "utf-8"), launcherScript("node", NPX_CLI_REL));
  assert.equal(
    fs.readFileSync(at(root, "lib/node_modules/npm/bin/npx-cli.js"), "utf-8"),
    "npx-cli",
  );
  assert.equal(fs.readFileSync(at(root, "bin/node"), "utf-8"), "NODE");
});

test("启动脚本真的能跑：从别的目录、经过另一层链接调用，都找得到同目录的程序", (t) => {
  if (process.platform !== "linux") {
    t.skip("只在 Linux 上执行 sh 脚本");
    return;
  }
  const root = tempDir(t);
  const tree = {
    // 假的 node：把收到的参数原样打出来。
    files: { "bin/node": '#!/bin/sh\necho "ran:$*"\n', "lib/cli.js": "x" },
    links: { "bin/npm": "../lib/cli.js" },
  };
  assert.equal(makeTree(root, tree), true);
  fixLinks("node", root);
  const outer = tempDir(t);
  fs.symlinkSync(at(root, "bin/npm"), path.join(outer, "my-npm"));
  const realBin = fs.realpathSync(at(root, "bin"));
  for (const command of [at(root, "bin/npm"), path.join(outer, "my-npm")]) {
    const result = spawnSync(command, ["--version", "a b"], { encoding: "utf-8", cwd: outer });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), `ran:${realBin}/../lib/cli.js --version a b`);
  }
});

test("有一个链接不合规就整体失败，一个文件都不动", (t) => {
  const cases = [
    { label: "没有规则", links: { "lib/python3.12/new-link": "../libpython3.12.so.1.0" } },
    { label: "指向目录之外", links: { "share/terminfo/x/out": "../../../../outside" } },
    { label: "绝对路径", links: { "share/terminfo/x/abs": "/etc/hostname" } },
    { label: "目标不存在", links: { "share/terminfo/x/broken": "missing" } },
    {
      label: "保留的链接目标过大",
      files: { "share/terminfo/x/big": "x".repeat(KEEP_LINK_MAX_BYTES + 1) },
      links: { "share/terminfo/x/big-link": "big" },
    },
    { label: "要改名的目标不在同目录", links: { "bin/python3": "../lib/libpython3.12.so.1.0" } },
  ];
  for (const { label, files, links } of cases) {
    const root = tempDir(t);
    const tree = {
      files: { ...PYTHON_TREE.files, ...files },
      links: { ...PYTHON_TREE.links, ...links },
    };
    if (!makeTree(root, tree)) {
      t.skip(SKIP_NO_SYMLINK);
      return;
    }
    const before = listLinks(root);
    assert.throws(() => fixLinks("python", root), assertCode(EXIT.LINK_FIX_FAILED), label);
    assert.deepEqual(listLinks(root), before, `${label}：链接应原样保留`);
    assert.equal(fs.readFileSync(at(root, "bin/python3.12"), "utf-8"), "REAL-PYTHON", label);
  }
});
