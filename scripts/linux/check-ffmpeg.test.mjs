import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { RESOURCE_SOURCE, RESOURCE_TARGET } from "../check-release-ffmpeg.mjs";
import {
  BUILD_SCRIPT,
  LINUX_FFMPEG_DIR,
  LINUX_FFMPEG_EXE,
  LINUX_RESOURCE_SOURCE,
  TAURI_LINUX_CONFIG,
  hasLinuxResourceMapping,
  readonlyConstants,
  runLinuxFfmpegCheck,
  staleBuildIssues,
} from "./check-ffmpeg.mjs";
import { CHECK_EXIT, FFMPEG_BUILD_INFO_FILE, FFMPEG_LICENSE_FILES } from "./package-constants.mjs";

const SCRIPT = [
  "#!/usr/bin/env bash",
  'readonly FFMPEG_VERSION="9.0.2"',
  'readonly FFMPEG_SHA256="aa11"',
  'readonly OPUS_VERSION="1.6.1"',
  'readonly OPUS_SHA256="bb22"',
  'readonly DEMUXERS="mov,ogg"',
  'readonly PARSERS="aac,opus"',
  'readonly DECODERS="aac,mp3"',
  'readonly ENCODERS="libopus,flac"',
  'readonly MUXERS="ogg,wav"',
  'readonly FILTERS="aresample,anull"',
  'readonly PROTOCOLS="file,pipe"',
  '  readonly INDENTED="不算"',
].join("\n");
const CONFIGURE_LINE =
  "configuration: --enable-demuxer='mov,ogg' --enable-parser='aac,opus' --enable-decoder='aac,mp3'" +
  " --enable-encoder='libopus,flac' --enable-muxer='ogg,wav' --enable-filter='aresample,anull'" +
  " --enable-protocol='file,pipe'";
/** 假程序既不是 ELF，校验值也和构建记录里写的（随手编的一串）对不上。 */
const FAKE_EXE = "not an elf";
const RECORDED_SHA256 = "64a3bc9e17a5b4ad4bd1d2a00b8c1b2ae7bf2e8d6f2a9a3b1d7a1e0e4a3f0f8b";

function buildInfo(overrides = {}) {
  const fields = {
    ffmpeg_version: "9.0.2",
    ffmpeg_source_sha256: "aa11",
    opus_version: "1.6.1",
    opus_source_sha256: "bb22",
    exe_sha256: RECORDED_SHA256,
    license: "LGPL v2.1 or later",
    ...overrides,
  };
  const lines = Object.entries(fields).map(([key, value]) => `${key}=${value}`);
  return [...lines, "---- ffmpeg -buildconf ----", CONFIGURE_LINE].join("\n");
}

test("readonlyConstants：只认顶格的 readonly 行", () => {
  const constants = readonlyConstants(SCRIPT);
  assert.equal(constants.get("FFMPEG_VERSION"), "9.0.2");
  assert.equal(constants.get("PROTOCOLS"), "file,pipe");
  assert.ok(!constants.has("INDENTED"));
});

test("构建记录和编译脚本一致时没有问题", () => {
  assert.deepEqual(staleBuildIssues(buildInfo(), SCRIPT), []);
});

test("脚本升了版本或换了源码包、二进制没重编：点名是哪个字段", () => {
  const issues = staleBuildIssues(buildInfo({ ffmpeg_version: "9.0.1" }), SCRIPT);
  assert.deepEqual(issues, ["构建记录的 ffmpeg_version 是 9.0.1，编译脚本里是 9.0.2，要重新编"]);
  const noOpus = buildInfo().replace("opus_source_sha256=bb22\n", "");
  assert.match(staleBuildIssues(noOpus, SCRIPT)[0], /opus_source_sha256 是 空/);
});

test("脚本改了组件清单、二进制没重编；脚本里少了常量也要说", () => {
  const moreDecoders = SCRIPT.replace('DECODERS="aac,mp3"', 'DECODERS="aac,mp3,flac"');
  assert.deepEqual(staleBuildIssues(buildInfo(), moreDecoders), [
    "构建记录里的组件和编译脚本的 DECODERS 不一样，要重新编",
  ]);
  const noMuxers = SCRIPT.replace('readonly MUXERS="ogg,wav"\n', "");
  assert.deepEqual(staleBuildIssues(buildInfo(), noMuxers), [`${BUILD_SCRIPT} 里找不到 MUXERS`]);
});

test("配置映射：必须把 Linux 版的目录装到 ffmpeg/", () => {
  const resources = { [LINUX_RESOURCE_SOURCE]: RESOURCE_TARGET };
  assert.ok(hasLinuxResourceMapping({ bundle: { resources } }));
  const windowsOnly = { [RESOURCE_SOURCE]: RESOURCE_TARGET };
  assert.ok(!hasLinuxResourceMapping({ bundle: { resources: windowsOnly } }));
  assert.ok(!hasLinuxResourceMapping({ bundle: {} }));
  assert.ok(!hasLinuxResourceMapping(null));
});

function makeRepo(t, { exe = FAKE_EXE, info = buildInfo(), mapped = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "check-ffmpeg-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file, content) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  };
  write(BUILD_SCRIPT, SCRIPT);
  const resources = mapped ? { [LINUX_RESOURCE_SOURCE]: RESOURCE_TARGET } : {};
  write(TAURI_LINUX_CONFIG, JSON.stringify({ bundle: { resources } }));
  for (const name of FFMPEG_LICENSE_FILES) write(`${LINUX_FFMPEG_DIR}/${name}`, "license");
  if (info !== null) write(`${LINUX_FFMPEG_DIR}/${FFMPEG_BUILD_INFO_FILE}`, info);
  if (exe !== null) write(`${LINUX_FFMPEG_DIR}/${LINUX_FFMPEG_EXE}`, exe);
  return root;
}

test("整个目录没编出来：缺的文件逐个列出，不抛异常", (t) => {
  const result = runLinuxFfmpegCheck({ desktopRoot: makeRepo(t, { exe: null, info: null }) });
  assert.equal(result.exitCode, CHECK_EXIT.FAILED);
  assert.deepEqual(result.lines.slice(1), [
    `  - 缺少 ${LINUX_FFMPEG_DIR}/${LINUX_FFMPEG_EXE}`,
    `  - 缺少 ${LINUX_FFMPEG_DIR}/${FFMPEG_BUILD_INFO_FILE}`,
  ]);
});

test("二进制被换过、不是 ELF、配置没映射：三样都报", (t) => {
  const result = runLinuxFfmpegCheck({ desktopRoot: makeRepo(t, { mapped: false }) });
  assert.equal(result.exitCode, CHECK_EXIT.FAILED);
  const text = result.lines.join("\n");
  assert.match(text, /ffmpeg 和 build-info.txt 的 exe_sha256 不一致/);
  assert.match(text, /读不出要求的 glibc 版本：不是 64 位小端 ELF 文件/);
  assert.match(text, /tauri\.linux\.conf\.json 缺少/);
});

test("构建记录里出现改变许可的开关：不合格", (t) => {
  const info = `${buildInfo()} --enable-gpl`;
  const result = runLinuxFfmpegCheck({ desktopRoot: makeRepo(t, { info }) });
  assert.match(result.lines.join("\n"), /--enable-gpl，不能分发/);
});
