import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { PYTHON_OFFICE_LIBS } from "../check-python-office-libs.mjs";
import {
  entriesFromReport,
  glibcProblems,
  lockProblems,
  normalizeName,
  parseLock,
  renderLock,
  wheelGlibcFloor,
} from "./python-libs-core.mjs";
import { PYTHON_LIBS_LOCK_PATH, checkPythonLibsLock } from "./runtimes-check.mjs";
import { EXIT } from "./runtimes-constants.mjs";
import { PrepareError } from "./runtimes-core.mjs";

const TOP_LEVEL = PYTHON_OFFICE_LIBS.map((lib) => lib.pip);
const SHA = { a: "a".repeat(64), b: "b".repeat(64), c: "c".repeat(64) };
// 仅为测试编的地址，不是任何真实发布。
const INDEX = "https://files.example.invalid/packages/ab/cd";

function reportItem(name, version, sha256, file) {
  return {
    download_info: { url: `${INDEX}/${file}`, archive_info: { hashes: { sha256 } } },
    metadata: { name, version },
  };
}

const REPORT = {
  version: "1",
  pip_version: "24.3.1",
  install: [
    reportItem("typing_extensions", "4.16.0", SHA.c, "typing_extensions-4.16.0-py3-none-any.whl"),
    reportItem("openpyxl", "3.1.5", SHA.b.toUpperCase(), "openpyxl-3.1.5-py2.py3-none-any.whl"),
    reportItem("python-docx", "1.2.0", SHA.a, "python_docx-1.2.0-py3-none-any.whl"),
    reportItem("lxml", "6.1.3", SHA.a, "lxml-6.1.3-cp312-cp312-manylinux_2_28_x86_64.whl"),
  ],
};

test("pip 报告 → 条目：名字规范化、哈希转小写、带上文件名；缺哈希或没有要装的包直接报错", () => {
  const entries = entriesFromReport(REPORT);
  assert.deepEqual(entries[0], {
    name: "typing-extensions",
    version: "4.16.0",
    sha256: SHA.c,
    file: "typing_extensions-4.16.0-py3-none-any.whl",
  });
  assert.equal(entries[1].sha256, SHA.b);
  const noHash = { install: [{ metadata: { name: "x", version: "1" }, download_info: {} }] };
  assert.throws(() => entriesFromReport(noHash), /x 缺版本或 sha256/);
  assert.throws(() => entriesFromReport({ install: [] }), /没有要安装的包/);
  assert.throws(() => entriesFromReport(null), /没有要安装的包/);
});

test("清单文本：顶层库按名单顺序在前、依赖按名字在后，头部和文件名是注释，读回来条目不变", () => {
  const entries = entriesFromReport(REPORT);
  const text = renderLock(["第一行", "", "第三行"], entries, ["python-docx", "openpyxl"]);
  const lines = text.split("\n");
  assert.deepEqual(lines.slice(0, 4), ["# 第一行", "#", "# 第三行", ""]);
  assert.ok(text.endsWith("\n"));
  const pins = lines.filter((line) => line && !line.startsWith("#"));
  assert.deepEqual(pins, [
    `python-docx==1.2.0 --hash=sha256:${SHA.a}`,
    `openpyxl==3.1.5 --hash=sha256:${SHA.b}`,
    `lxml==6.1.3 --hash=sha256:${SHA.a}`,
    `typing-extensions==4.16.0 --hash=sha256:${SHA.c}`,
  ]);
  assert.ok(lines.includes("# lxml-6.1.3-cp312-cp312-manylinux_2_28_x86_64.whl"));
  assert.deepEqual(
    parseLock(text),
    ["python-docx", "openpyxl", "lxml", "typing-extensions"].map((name) =>
      entries.find((entry) => entry.name === name),
    ),
  );
  // 文件名注释只认紧挨着的那一行：中间隔了别的注释或空行就不算这个包的。
  const detached = `# a-1-py3-none-any.whl\n\na==1 --hash=sha256:${SHA.a}\n`;
  assert.equal(parseLock(detached)[0].file, "");
});

test("要求的 glibc：几个平台标签取最低的，老写法认得，和平台无关的不查；超线和看不出来的都报", () => {
  const wheel = (platform) => `x-1.0-cp312-cp312-${platform}.whl`;
  assert.equal(wheelGlibcFloor(wheel("manylinux_2_28_x86_64")), "2.28");
  assert.equal(
    wheelGlibcFloor(wheel("manylinux2014_x86_64.manylinux_2_17_x86_64.manylinux_2_28_x86_64")),
    "2.17",
  );
  assert.equal(wheelGlibcFloor(wheel("manylinux_2_5_x86_64.manylinux1_x86_64")), "2.5");
  assert.equal(wheelGlibcFloor("openpyxl-3.1.5-py2.py3-none-any.whl"), null);
  const LIMIT = "2.35";
  const entry = (file) => ({ name: "x", version: "1.0", sha256: SHA.a, file });
  const ok = [entry(wheel("manylinux_2_34_x86_64")), entry("x-1.0-py3-none-any.whl")];
  assert.deepEqual(glibcProblems(ok, LIMIT), []);
  const problemOf = (file) => glibcProblems([entry(file)], LIMIT).join(" | ");
  assert.match(
    problemOf(wheel("manylinux_2_39_x86_64")),
    /^x 挑中的 .* 要求 glibc 2\.39，高于上限 2\.35$/,
  );
  assert.match(problemOf(wheel("musllinux_1_2_x86_64")), /没有 manylinux 标签/);
  assert.match(problemOf("x-1.0.tar.gz"), /不是 wheel/);
  assert.match(problemOf(""), /清单里没写文件名/);
});

test("读清单：没钉版本、没带哈希、哈希长度不对的行都报出行号，不悄悄跳过", () => {
  assert.throws(() => parseLock(`# 头\n\nopenpyxl>=3.1 --hash=sha256:${SHA.a}\n`), /第 3 行看不懂/);
  assert.throws(() => parseLock("openpyxl==3.1.5\n"), /第 1 行看不懂/);
  assert.throws(() => parseLock("openpyxl==3.1.5 --hash=sha256:abc\n"), /第 1 行看不懂/);
  assert.deepEqual(parseLock("# 只有注释\r\n\r\n"), []);
});

test("完整性：名单里的库缺了、同一个包出现两次都报；名字写法不同算同一个包", () => {
  const entry = (name) => ({ name: normalizeName(name), version: "1", sha256: SHA.a });
  assert.deepEqual(lockProblems([entry("Python_PPTX"), entry("lxml")], ["python-pptx"]), []);
  assert.deepEqual(lockProblems([entry("lxml")], ["python-pptx", "pypdf"]), [
    "清单里没有 python-pptx",
    "清单里没有 pypdf",
  ]);
  assert.deepEqual(lockProblems([entry("lxml"), entry("LXML")], []), [
    "lxml 在清单里出现了不止一次",
  ]);
});

test("仓库里的锁清单：读得出来，名单里的库一个不缺，没有重复的包", () => {
  const entries = parseLock(fs.readFileSync(PYTHON_LIBS_LOCK_PATH, "utf-8"));
  assert.deepEqual(lockProblems(entries, TOP_LEVEL), []);
  assert.ok(entries.length >= TOP_LEVEL.length);
  assert.doesNotThrow(() => checkPythonLibsLock());
});

test("打包前的清单检查：文件不存在、格式不对都按“锁文件不完整”的退出码停下", (t) => {
  const isLockInvalid = (err) => err instanceof PrepareError && err.code === EXIT.LOCK_INVALID;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "python-libs-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => checkPythonLibsLock(path.join(dir, "missing.txt")), isLockInvalid);
  const unpinned = path.join(dir, "lock.txt");
  fs.writeFileSync(unpinned, "openpyxl\n");
  assert.throws(() => checkPythonLibsLock(unpinned), isLockInvalid);
});
