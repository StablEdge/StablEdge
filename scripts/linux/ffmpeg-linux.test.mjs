/**
 * Linux 和 Windows 各有一份 ffmpeg 编译脚本（工具链和链接方式不同，合不成一份），
 * 但编的必须是同一个东西：版本、源码校验值、开启的组件一项都不能差。这里逐项比对，
 * 免得只改了一边。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  BUILD_INFO_FILE,
  LICENSE_FILES,
  RESOURCE_SOURCE,
  RESOURCE_TARGET,
} from "../check-release-ffmpeg.mjs";
import { LINUX_FFMPEG_EXE, LINUX_RESOURCE_SOURCE, readonlyConstants } from "./check-ffmpeg.mjs";
import {
  BUNDLED_PROGRAM,
  FFMPEG_BUILD_INFO_FILE,
  FFMPEG_LICENSE_FILES,
  MAX_GLIBC_VERSION,
} from "./package-constants.mjs";

const WINDOWS_SCRIPT = readFileSync(new URL("../ffmpeg/build-ffmpeg.sh", import.meta.url), "utf-8");
const LINUX_SCRIPT = readFileSync(
  new URL("../ffmpeg/build-ffmpeg-linux.sh", import.meta.url),
  "utf-8",
);

const LINUX_CONFIG = JSON.parse(
  readFileSync(new URL("../../src-tauri/tauri.linux.conf.json", import.meta.url), "utf-8"),
);

/** 两份脚本里必须同值的常量。 */
const SHARED_CONSTANTS = [
  "FFMPEG_VERSION",
  "FFMPEG_URL",
  "FFMPEG_SHA256",
  "OPUS_VERSION",
  "OPUS_URL",
  "OPUS_SHA256",
  "DEMUXERS",
  "PARSERS",
  "DECODERS",
  "ENCODERS",
  "MUXERS",
  "FILTERS",
  "PROTOCOLS",
  "LGPL_MARKER",
  "LGPL_VERSION_MARKER",
  "BUILD_ROOT_PLACEHOLDER",
];
const ARGS_START = "CONFIGURE_ARGS=(";
const ARGS_END = ")";
/** 决定「编进去什么」的开关；路径、链接方式、pkg-config 的名字两边本来就不同，不比。 */
const FEATURE_SWITCH = /--(enable|disable)-[a-z0-9-]+(="[^"]*")?/g;
/** 任何一个出现都说明不再是 LGPL 版。 */
const FORBIDDEN_SWITCHES = ["--enable-gpl", "--enable-nonfree", "--enable-version3"];

function featureSwitches(script) {
  const lines = script.split(/\r?\n/);
  const start = lines.indexOf(ARGS_START);
  const end = lines.indexOf(ARGS_END, start);
  assert.ok(start >= 0 && end > start, "找不到 CONFIGURE_ARGS 数组");
  return lines
    .slice(start + 1, end)
    .flatMap((line) => line.match(FEATURE_SWITCH) ?? [])
    .sort();
}

test("两份 ffmpeg 编译脚本的版本、源码校验值、组件清单逐项相同", () => {
  const windows = readonlyConstants(WINDOWS_SCRIPT);
  const linux = readonlyConstants(LINUX_SCRIPT);
  for (const name of SHARED_CONSTANTS) {
    assert.ok(windows.has(name), `Windows 脚本里没有 ${name}`);
    assert.equal(linux.get(name), windows.get(name), name);
  }
});

test("两份脚本传给 configure 的功能开关相同，都没有改变许可的开关", () => {
  const windows = featureSwitches(WINDOWS_SCRIPT);
  const linux = featureSwitches(LINUX_SCRIPT);
  assert.ok(windows.length > 0);
  assert.deepEqual(linux, windows);
  for (const forbidden of FORBIDDEN_SWITCHES) {
    assert.ok(!linux.some((item) => item.startsWith(forbidden)), forbidden);
  }
});

test("随包文件名和 Windows 那份相同，编译脚本会产出这些文件", () => {
  assert.deepEqual(FFMPEG_LICENSE_FILES, [...LICENSE_FILES]);
  assert.equal(FFMPEG_BUILD_INFO_FILE, BUILD_INFO_FILE);
  for (const name of [...FFMPEG_LICENSE_FILES, FFMPEG_BUILD_INFO_FILE, LINUX_FFMPEG_EXE]) {
    assert.ok(LINUX_SCRIPT.includes(`"\${OUT_DIR}/${name}"`), name);
  }
});

test("Linux 配置去掉 Windows 版的目录，把 Linux 版的装到主程序找它的位置", () => {
  const resources = LINUX_CONFIG.bundle.resources;
  assert.equal(resources[RESOURCE_SOURCE], null);
  assert.equal(resources[LINUX_RESOURCE_SOURCE], RESOURCE_TARGET);
  assert.ok(BUNDLED_PROGRAM.FFMPEG.endsWith(`/${RESOURCE_TARGET}${LINUX_FFMPEG_EXE}`));
});

test("Linux 脚本里的 glibc 上限和包检查用的是同一个值", () => {
  assert.equal(readonlyConstants(LINUX_SCRIPT).get("MAX_GLIBC_VERSION"), MAX_GLIBC_VERSION);
});
