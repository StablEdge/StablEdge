import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { PERMISSION_MASK } from "./package-constants.mjs";
import { dropSharedWrite } from "./runtimes-modes.mjs";

const WINDOWS = "win32";
const SKIP_NO_MODE_BITS = "当前系统没有同组、其他人这两组权限位";
const skip = process.platform === WINDOWS ? SKIP_NO_MODE_BITS : false;

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "runtimes-modes-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** 建一个文件并把权限定死；不靠 writeFileSync 的 mode 参数，它会被当前 umask 削掉几位。 */
function fileWithMode(filePath, mode) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, "x");
  fs.chmodSync(filePath, mode);
}

function modeOf(filePath) {
  return fs.lstatSync(filePath).mode & PERMISSION_MASK;
}

test("同组可写、其他人可写被去掉，可执行位和别的位不动，返回改了几个", { skip }, (t) => {
  const root = path.join(tempDir(t), "python");
  fileWithMode(path.join(root, "bin", "python3"), 0o775);
  fileWithMode(path.join(root, "lib", "a.py"), 0o664);
  fileWithMode(path.join(root, "lib", "b.py"), 0o666);
  fileWithMode(path.join(root, "lib", "clean.py"), 0o644);
  // 目录的权限也逐个定死：mkdir 出来的跟着 umask 走，各台机器不一样。
  fs.chmodSync(path.join(root, "bin"), 0o755);
  fs.chmodSync(path.join(root, "lib"), 0o777);
  fs.chmodSync(root, 0o775);

  assert.equal(dropSharedWrite(root), 5);
  assert.equal(modeOf(path.join(root, "bin", "python3")), 0o755);
  assert.equal(modeOf(path.join(root, "lib", "a.py")), 0o644);
  assert.equal(modeOf(path.join(root, "lib", "b.py")), 0o644);
  assert.equal(modeOf(path.join(root, "lib", "clean.py")), 0o644);
  assert.equal(modeOf(path.join(root, "lib")), 0o755);
  assert.equal(modeOf(root), 0o755);
  assert.equal(dropSharedWrite(root), 0, "再跑一遍没有可改的");
});

test("符号链接不跟：链接指向目录之外的文件时，那个文件的权限不动", { skip }, (t) => {
  const base = tempDir(t);
  const root = path.join(base, "node");
  const outside = path.join(base, "outside.txt");
  fileWithMode(outside, 0o666);
  fileWithMode(path.join(root, "bin", "node"), 0o755);
  fs.chmodSync(path.join(root, "bin"), 0o755);
  fs.chmodSync(root, 0o755);
  fs.symlinkSync(outside, path.join(root, "bin", "link"));

  assert.equal(dropSharedWrite(root), 0);
  assert.equal(modeOf(outside), 0o666);
});
