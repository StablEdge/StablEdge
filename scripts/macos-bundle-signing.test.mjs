import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  ensureMacosTrackedExecutables,
  MACOS_TRACKED_EXECUTABLES,
} from "./macos-bundle-signing.mjs";

const posix = process.platform !== "win32";

test("名单里是 rg、ffmpeg 和两份 mac 脚本", () => {
  assert.ok(MACOS_TRACKED_EXECUTABLES.includes("src-tauri/resources/ripgrep-macos/rg"));
  assert.ok(MACOS_TRACKED_EXECUTABLES.includes("src-tauri/resources/ffmpeg-macos/ffmpeg"));
  assert.ok(MACOS_TRACKED_EXECUTABLES.includes("scripts/macos-cc-no-fixup-chains.sh"));
});

test("缺可执行位的补上，已有的和不存在的跳过", { skip: !posix }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "macos-exec-"));
  try {
    fs.mkdirSync(path.join(root, "a"), { recursive: true });
    fs.writeFileSync(path.join(root, "a/no-x"), "x");
    fs.chmodSync(path.join(root, "a/no-x"), 0o644);
    fs.writeFileSync(path.join(root, "a/has-x"), "x");
    fs.chmodSync(path.join(root, "a/has-x"), 0o755);
    const fixed = ensureMacosTrackedExecutables(root, ["a/no-x", "a/has-x", "a/missing"]);
    assert.deepEqual(fixed, ["a/no-x"]);
    assert.equal(fs.statSync(path.join(root, "a/no-x")).mode & 0o777, 0o755);
    assert.equal(fs.statSync(path.join(root, "a/has-x")).mode & 0o777, 0o755);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
