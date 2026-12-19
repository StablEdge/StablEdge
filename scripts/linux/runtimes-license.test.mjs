/** 许可文件落位：路径怎么算、什么时候拒绝。只碰临时目录。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  PrepareError,
  loadLock,
  placeLicenseFiles,
  pythonLicenseSegments,
} from "./prepare-runtimes.mjs";
import { EXIT, PYTHON_LICENSE_FILE, RUNTIME } from "./runtimes-constants.mjs";

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "runtimes-license-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function pythonStep(targetDir, versionPrefix = "3.12.") {
  return {
    name: RUNTIME.PYTHON,
    targetDir,
    licenseSegments: pythonLicenseSegments({ versionPrefix }),
  };
}

function writeSource(targetDir, text) {
  const source = path.join(targetDir, "lib", "python3.12", PYTHON_LICENSE_FILE);
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, text);
  return source;
}

test("许可文件路径取 versionPrefix 的主.次，不取完整版本号", () => {
  assert.deepEqual(pythonLicenseSegments({ versionPrefix: "3.12." }), [
    "lib",
    "python3.12",
    PYTHON_LICENSE_FILE,
  ]);
  assert.deepEqual(pythonLicenseSegments({ versionPrefix: " 3.13. " })[1], "python3.13");
});

test("versionPrefix 写不出主.次时按锁文件错误拒绝", () => {
  for (const bad of ["", "3.12.10", "abc", ".", undefined]) {
    assert.throws(
      () => pythonLicenseSegments({ versionPrefix: bad }),
      (err) => err instanceof PrepareError && err.code === EXIT.LOCK_INVALID,
      `versionPrefix=${String(bad)}`,
    );
  }
});

test("仓库锁文件能算出一个 lib/python<主.次>/ 下的许可文件路径", () => {
  const lock = loadLock();
  const segments = pythonLicenseSegments(lock.runtimes.python);
  assert.equal(segments.length, 3);
  assert.match(segments.join("/"), /^lib\/python[0-9]+\.[0-9]+\/LICENSE\.txt$/);
});

test("复制到资源目录根上，内容逐字节相同，返回放好的相对路径", (t) => {
  const targetDir = tempDir(t);
  const text = "A. HISTORY OF THE SOFTWARE\n==\n测试用许可文本\n";
  writeSource(targetDir, text);
  assert.deepEqual(placeLicenseFiles(pythonStep(targetDir)), [PYTHON_LICENSE_FILE]);
  assert.equal(fs.readFileSync(path.join(targetDir, PYTHON_LICENSE_FILE), "utf-8"), text);
  // 原来那份留着：标准库自己的 LICENSE.txt 不因为根上多了一份就删掉。
  assert.equal(
    fs.readFileSync(path.join(targetDir, "lib", "python3.12", PYTHON_LICENSE_FILE), "utf-8"),
    text,
  );
});

test("上游包里没有这份许可文件时失败，也不造出空文件", (t) => {
  const targetDir = tempDir(t);
  assert.throws(
    () => placeLicenseFiles(pythonStep(targetDir)),
    (err) => err instanceof PrepareError && err.code === EXIT.LICENSE_FAILED,
  );
  assert.equal(fs.existsSync(path.join(targetDir, PYTHON_LICENSE_FILE)), false);
});

test("许可文件是空的按没放好处理", (t) => {
  const targetDir = tempDir(t);
  writeSource(targetDir, "");
  assert.throws(
    () => placeLicenseFiles(pythonStep(targetDir)),
    (err) => err instanceof PrepareError && err.code === EXIT.LICENSE_FAILED,
  );
});

test("根上已有同名文件时不覆盖，原有内容不动", (t) => {
  const targetDir = tempDir(t);
  writeSource(targetDir, "上游许可\n");
  const target = path.join(targetDir, PYTHON_LICENSE_FILE);
  fs.writeFileSync(target, "我先放着的\n");
  assert.throws(
    () => placeLicenseFiles(pythonStep(targetDir)),
    (err) => err instanceof PrepareError && err.code === EXIT.LICENSE_FAILED,
  );
  assert.equal(fs.readFileSync(target, "utf-8"), "我先放着的\n");
});

test("Node 和 ripgrep 不用挪，目录不存在也不碰盘", () => {
  const missing = path.join(os.tmpdir(), "runtimes-license-not-created");
  for (const name of [RUNTIME.NODE, RUNTIME.RIPGREP]) {
    assert.deepEqual(placeLicenseFiles({ name, targetDir: missing, licenseSegments: null }), []);
  }
  assert.equal(fs.existsSync(missing), false);
});
