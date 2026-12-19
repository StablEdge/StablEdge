// mac 分支（保护清单 §51）：check-release-ffmpeg 的 macOS 布局用例。
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  BUILD_INFO_FILE,
  LICENSE_FILES,
  MACOS_LAYOUT,
  RESOURCE_SOURCE,
  RESOURCE_TARGET,
  TAURI_CONFIG,
  hasMacosResourceMapping,
  runReleaseFfmpegCheck,
} from "./check-release-ffmpeg.mjs";

const EXE_BYTES = Buffer.from("fake mac ffmpeg");
const EXE_SHA = crypto.createHash("sha256").update(EXE_BYTES).digest("hex");
const GOOD_OVERLAY = { [RESOURCE_SOURCE]: null, [MACOS_LAYOUT.source]: RESOURCE_TARGET };

function withMacRepo({ exe = EXE_BYTES, overlay = GOOD_OVERLAY } = {}, fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ffmpeg-mac-check-"));
  try {
    const dir = path.join(root, MACOS_LAYOUT.resourceDir);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, MACOS_LAYOUT.exe), exe);
    fs.writeFileSync(
      path.join(dir, BUILD_INFO_FILE),
      `exe_sha256=${EXE_SHA}\nlicense=LGPL v2.1 or later\n`,
    );
    for (const name of LICENSE_FILES) fs.writeFileSync(path.join(dir, name), "license");
    const base = { bundle: { resources: { [RESOURCE_SOURCE]: RESOURCE_TARGET } } };
    fs.writeFileSync(path.join(root, TAURI_CONFIG), JSON.stringify(base));
    fs.writeFileSync(
      path.join(root, MACOS_LAYOUT.overlayConfig),
      JSON.stringify({ bundle: { resources: overlay } }),
    );
    return fn(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("mac 布局合规时通过", () => {
  withMacRepo({}, (root) => {
    assert.equal(runReleaseFfmpegCheck({ desktopRoot: root, platform: "darwin" }).exitCode, 0);
  });
});

test("mac 二进制被换掉或 overlay 映射缺失时拦下", () => {
  withMacRepo({ exe: Buffer.from("swapped") }, (root) => {
    assert.equal(runReleaseFfmpegCheck({ desktopRoot: root, platform: "darwin" }).exitCode, 1);
  });
  withMacRepo({ overlay: { [MACOS_LAYOUT.source]: RESOURCE_TARGET } }, (root) => {
    assert.equal(runReleaseFfmpegCheck({ desktopRoot: root, platform: "darwin" }).exitCode, 1);
  });
  assert.equal(hasMacosResourceMapping({ bundle: { resources: GOOD_OVERLAY } }), true);
});
