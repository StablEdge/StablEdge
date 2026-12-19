import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  checkMacosPythonCompat,
  COMPAT_MODULE_SRC_REL,
  compareVersions,
  FORCE_ENV,
  parseMinos,
  parseVersionJson,
  readCompatConstants,
} from "./check-macos-python-compat.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REAL_SOURCE = fs.readFileSync(path.join(REPO_ROOT, COMPAT_MODULE_SRC_REL), "utf-8");
const CONSTANTS = readCompatConstants(REAL_SOURCE);
const TARGET = { arch: "aarch64", swiftArch: "arm64" };

const OTOOL_MINOS = (minos) =>
  `Load command 9\n      cmd LC_BUILD_VERSION\n  cmdsize 32\n platform 1\n    minos ${minos}\n      sdk 26.0\n`;

/** 搭一个最小仓库：pdfium_compat.py 源 + 已 provision 的随包 Python。 */
function makeRepo({
  version = CONSTANTS.version,
  module = REAL_SOURCE,
  pth = true,
  dylib = true,
} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "compat-check-"));
  const src = path.join(root, COMPAT_MODULE_SRC_REL);
  fs.mkdirSync(path.dirname(src), { recursive: true });
  fs.writeFileSync(src, REAL_SOURCE);
  const stdlib = path.join(root, "src-tauri", "resources", "python", "lib", "python3.12");
  const sp = path.join(stdlib, "site-packages");
  fs.mkdirSync(sp, { recursive: true });
  if (module !== null) fs.writeFileSync(path.join(sp, `${CONSTANTS.moduleName}.py`), module);
  if (pth) {
    fs.writeFileSync(
      path.join(sp, CONSTANTS.pthName),
      `import ${CONSTANTS.moduleName}; ${CONSTANTS.moduleName}.activate_for_bundled_python()\n`,
    );
  }
  const compat = path.join(stdlib, ...CONSTANTS.subdir);
  const [major, minor, patch] = version.split(".").map(Number);
  fs.mkdirSync(path.join(compat, "pypdfium2"), { recursive: true });
  fs.writeFileSync(
    path.join(compat, "pypdfium2", "version.json"),
    JSON.stringify({ major, minor, patch }),
  );
  fs.mkdirSync(path.join(compat, `pypdfium2-${version}.dist-info`));
  fs.mkdirSync(path.join(compat, "pypdfium2_raw"));
  if (dylib) fs.writeFileSync(path.join(compat, "pypdfium2_raw", "libpdfium.dylib"), "x");
  return { root, compat };
}

/** lipo / otool / python 三类调用的假实现。 */
function fakeSpawn({ archs = "arm64", minos = "12.0", probe = null } = {}) {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    if (cmd === "lipo") return { status: 0, stdout: `${archs}\n` };
    if (cmd === "otool") return { status: 0, stdout: OTOOL_MINOS(minos) };
    return probe ?? { status: 1, stdout: "", stderr: "no python" };
  };
  return { spawn, calls };
}

describe("parsers", () => {
  it("从 pdfium_compat.py 读出版本、目录与文件名", () => {
    assert.ok(CONSTANTS, "pdfium_compat.py 常量格式变了：同步改 readCompatConstants");
    assert.match(CONSTANTS.version, /^\d+\.\d+\.\d+$/);
    assert.deepEqual(CONSTANTS.subdir, ["stabledge-compat", "macos12"]);
    assert.equal(CONSTANTS.moduleName, "_stabledge_compat");
    assert.equal(CONSTANTS.pthName, "stabledge_compat.pth");
    assert.equal(readCompatConstants("nothing here"), null);
  });

  it("FORCE_ENV 与 Python 侧同名", () => {
    assert.match(REAL_SOURCE, new RegExp(`^FORCE_ENV = "${FORCE_ENV}"$`, "m"));
  });

  it("version.json → 点分版本", () => {
    assert.equal(parseVersionJson('{"major":5,"minor":11,"patch":0,"beta":null}'), "5.11.0");
    assert.equal(parseVersionJson("{}"), null);
    assert.equal(parseVersionJson("not json"), null);
  });

  it("otool -l 的 minos / 旧式 version-min", () => {
    assert.equal(parseMinos(OTOOL_MINOS("12.0")), "12.0");
    assert.equal(
      parseMinos(
        "      cmd LC_VERSION_MIN_MACOSX\n  cmdsize 16\n  version 10.13\n      sdk 11.0\n",
      ),
      "10.13",
    );
    assert.equal(parseMinos(""), null);
  });

  it("版本比较", () => {
    assert.ok(compareVersions("13.0", "12.0") > 0);
    assert.equal(compareVersions("12", "12.0"), 0);
    assert.ok(compareVersions("11.5", "12.0") < 0);
  });
});

describe("checkMacosPythonCompat", () => {
  it("交叉编译：静态项齐全即通过，不执行解释器", () => {
    const { root } = makeRepo();
    const { spawn, calls } = fakeSpawn({ archs: "x86_64" });
    const r = checkMacosPythonCompat({
      root,
      target: { arch: "x86_64", swiftArch: "x86_64" },
      cross: true,
      spawn,
    });
    assert.deepEqual(r.problems, []);
    assert.ok(calls.every((c) => c.cmd === "lipo" || c.cmd === "otool"));
  });

  it("非交叉：强制兼容分支实测加载兼容版", () => {
    const { root, compat } = makeRepo();
    const raw = path.join(compat, "pypdfium2_raw", "__init__.py");
    fs.writeFileSync(raw, "");
    const { spawn, calls } = fakeSpawn({
      probe: { status: 0, stdout: `${JSON.stringify({ version: CONSTANTS.version, raw })}\n` },
    });
    const r = checkMacosPythonCompat({ root, target: TARGET, cross: false, spawn });
    assert.deepEqual(r.problems, []);
    const probe = calls.find((c) => c.cmd.endsWith(path.join("bin", "python3")));
    assert.equal(probe.opts.env[FORCE_ENV], "1");
  });

  it("实测加载到主版本（或别处）时报红", () => {
    const { root } = makeRepo();
    const { spawn } = fakeSpawn({
      probe: { status: 0, stdout: JSON.stringify({ version: "5.14.0", raw: "/elsewhere" }) },
    });
    const r = checkMacosPythonCompat({ root, target: TARGET, cross: false, spawn });
    assert.equal(r.problems.length, 1);
    assert.match(r.problems[0], /没有加载兼容版/);
  });

  it("版本不对、模块过期、缺 .pth、缺 dylib 都报红并给出 provision 命令", () => {
    const cases = [
      [{ version: "5.14.0" }, /期望/],
      [{ module: "# stale\n" }, /不一致/],
      [{ module: null }, /_stabledge_compat\.py/],
      [{ pth: false }, /stabledge_compat\.pth/],
      [{ dylib: false }, /libpdfium\.dylib/],
    ];
    for (const [opts, pattern] of cases) {
      const { root } = makeRepo(opts);
      const r = checkMacosPythonCompat({
        root,
        target: TARGET,
        cross: true,
        spawn: fakeSpawn().spawn,
      });
      assert.ok(
        r.problems.some((p) => pattern.test(p)),
        `${JSON.stringify(opts)} → ${r.problems}`,
      );
      assert.ok(r.problems.every((p) => !/修复/.test(p) || /provision-bundled-python/.test(p)));
    }
  });

  it("dylib 架构不符或 minos > 12.0 报红", () => {
    const { root } = makeRepo();
    let r = checkMacosPythonCompat({
      root,
      target: TARGET,
      cross: true,
      spawn: fakeSpawn({ archs: "x86_64" }).spawn,
    });
    assert.ok(r.problems.some((p) => /arm64/.test(p)));
    r = checkMacosPythonCompat({
      root,
      target: TARGET,
      cross: true,
      spawn: fakeSpawn({ minos: "13.0" }).spawn,
    });
    assert.ok(r.problems.some((p) => /13\.0/.test(p)));
  });
});
