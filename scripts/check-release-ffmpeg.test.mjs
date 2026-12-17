import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  BUILD_INFO_FILE,
  FFMPEG_EXE,
  FFMPEG_RESOURCE_DIR,
  LICENSE_FILES,
  RESOURCE_SOURCE,
  RESOURCE_TARGET,
  TAURI_CONFIG,
  buildInfoIssues,
  hasResourceMapping,
  parseBuildInfo,
  runReleaseFfmpegCheck,
} from "./check-release-ffmpeg.mjs";

const EXE_BYTES = Buffer.from("fake ffmpeg");
const EXE_SHA = crypto.createHash("sha256").update(EXE_BYTES).digest("hex");

function buildInfo({
  sha = EXE_SHA,
  license = "LGPL v2.1 or later",
  configure = "--enable-libopus",
} = {}) {
  return [
    "ffmpeg_version=9.0.2",
    `exe_sha256=${sha}`,
    `license=${license}`,
    "---- ffmpeg -buildconf ----",
    `  configuration: --disable-everything ${configure}`,
    "",
  ].join("\n");
}

function withRepo({ info = buildInfo(), exe = EXE_BYTES, mapping = true, skip = [] } = {}, fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ffmpeg-check-"));
  try {
    const dir = path.join(root, FFMPEG_RESOURCE_DIR);
    fs.mkdirSync(dir, { recursive: true });
    const files = { [FFMPEG_EXE]: exe, [BUILD_INFO_FILE]: info };
    for (const name of LICENSE_FILES) files[name] = "license";
    for (const [name, body] of Object.entries(files)) {
      if (!skip.includes(name)) fs.writeFileSync(path.join(dir, name), body);
    }
    const resources = mapping ? { [RESOURCE_SOURCE]: RESOURCE_TARGET } : {};
    fs.writeFileSync(path.join(root, TAURI_CONFIG), JSON.stringify({ bundle: { resources } }));
    return fn(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("合规的构建通过", () => {
  withRepo({}, (root) => assert.equal(runReleaseFfmpegCheck({ desktopRoot: root }).exitCode, 0));
});

test("出现 gpl / nonfree / version3 一律拦下", () => {
  for (const flag of ["--enable-gpl", "--enable-nonfree", "--enable-version3"]) {
    const issues = buildInfoIssues(buildInfo({ configure: flag }));
    assert.ok(
      issues.some((s) => s.includes(flag)),
      flag,
    );
  }
});

test("许可不是 LGPL 或缺 SHA 时报错", () => {
  assert.ok(buildInfoIssues(buildInfo({ license: "GPL v2" })).length > 0);
  assert.ok(buildInfoIssues(buildInfo({ sha: "" })).length > 0);
});

test("二进制和构建记录的 SHA 不一致时拦下", () => {
  withRepo({ exe: Buffer.from("swapped") }, (root) => {
    const result = runReleaseFfmpegCheck({ desktopRoot: root });
    assert.equal(result.exitCode, 1);
    assert.ok(result.lines.some((l) => l.includes("不一致")));
  });
});

test("缺许可文件或缺资源映射时拦下", () => {
  withRepo({ skip: [LICENSE_FILES[0]] }, (root) => {
    assert.equal(runReleaseFfmpegCheck({ desktopRoot: root }).exitCode, 1);
  });
  withRepo({ mapping: false }, (root) => {
    assert.equal(runReleaseFfmpegCheck({ desktopRoot: root }).exitCode, 1);
  });
});

test("解析 build-info 只取 key=value 行", () => {
  const info = parseBuildInfo(buildInfo());
  assert.equal(info.get("ffmpeg_version"), "9.0.2");
  assert.equal(info.get("exe_sha256"), EXE_SHA);
  assert.equal(hasResourceMapping({ bundle: { resources: ["a"] } }), false);
});
