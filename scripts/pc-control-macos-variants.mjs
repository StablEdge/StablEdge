/**
 * macOS 内置「电脑控制」插件的两个变体（保护清单 §39），构建脚本 build-pc-control-macos.mjs 与
 * check-bundle.mjs 共用这一份描述，避免各写一份路径 / 部署目标。
 *
 *   变体     仓库目录（plugin.json + 产物 pc-host）        .app 内 builtin-plugins/<dir>       swiftc 部署目标  -D
 *   macos14  plugin/com.stabledge.pc-control.macos         com.stabledge.pc-control           14.0            —
 *   macos12  plugin/com.stabledge.pc-control.macos12       com.stabledge.pc-control.macos12   12.0            PC_HOST_MACOS12
 *
 * 两个变体编译同一份 Swift 源码（plugin/com.stabledge.pc-control.macos/host/），12 版以 -D PC_HOST_MACOS12
 * 换成 CoreGraphics 截图后端（CaptureLegacy.swift），不链接 ScreenCaptureKit；worker main.mjs 与 SKILL.md
 * 由 tauri.macos.conf.json 从 14 版目录映射过去，仓库里不复制。
 */
import { spawnSync } from "node:child_process";
import path from "node:path";

/** Swift 源码、host-tests、worker / Skill 都在 14 版目录。 */
export const PC_CONTROL_MACOS_SOURCE_DIR = "plugin/com.stabledge.pc-control.macos";

export const PC_CONTROL_MACOS_VARIANTS = Object.freeze([
  Object.freeze({
    id: "macos14",
    pluginDir: "plugin/com.stabledge.pc-control.macos",
    bundleDir: "com.stabledge.pc-control",
    minMacos: "14.0",
    defines: Object.freeze([]),
    forbiddenFrameworks: Object.freeze([]),
  }),
  Object.freeze({
    id: "macos12",
    pluginDir: "plugin/com.stabledge.pc-control.macos12",
    bundleDir: "com.stabledge.pc-control.macos12",
    minMacos: "12.0",
    defines: Object.freeze(["PC_HOST_MACOS12"]),
    // ScreenCaptureKit 截图接口要 macOS 14，12 版链接它会在 12 / 13 上启动即崩（dyld 找不到符号）。
    forbiddenFrameworks: Object.freeze(["ScreenCaptureKit"]),
  }),
]);

/** 变体产物 pc-host 相对仓库根的路径。 */
export function pcHostRel(variant) {
  return path.posix.join(variant.pluginDir, "payload", "worker", "pc-host");
}

/** `otool -l` 输出里 LC_BUILD_VERSION 的 minos（老格式 LC_VERSION_MIN_MACOSX 的 version）；读不到返回 null。 */
export function parseMinos(otoolLoadCommands) {
  const text = String(otoolLoadCommands ?? "");
  const build = /cmd LC_BUILD_VERSION[\s\S]*?\n\s*minos (\d+(?:\.\d+)*)/.exec(text);
  if (build) return build[1];
  const legacy = /cmd LC_VERSION_MIN_MACOSX[\s\S]*?\n\s*version (\d+(?:\.\d+)*)/.exec(text);
  return legacy ? legacy[1] : null;
}

/** `otool -L` 输出 → 依赖库路径数组（跳过第一行的文件名）。 */
export function parseLinkedLibraries(otoolL) {
  return String(otoolL ?? "")
    .split("\n")
    .slice(1)
    .map((l) => l.trim().replace(/\s+\(compatibility version[^)]*\)$/, ""))
    .filter(Boolean);
}

/** 比较 `12.0` 与 `12` 这类版本号是否相同。 */
export function sameVersion(a, b) {
  const norm = (v) => String(v).split(".").map(Number).concat([0, 0, 0]).slice(0, 3).join(".");
  return norm(a) === norm(b);
}

/**
 * 静态检查一个变体的 pc-host：部署目标等于变体的 minMacos，且不链接禁止的框架。
 * 返回问题描述数组（空 = 通过）；otool 跑不起来时返回一条说明。不执行二进制（交叉编译也可用）。
 */
export function checkPcHostBinary(file, variant, spawn = spawnSync) {
  const problems = [];
  const lc = spawn("otool", ["-l", file], { encoding: "utf-8" });
  if (lc.error || lc.status !== 0) return [`otool -l 失败（需要 Xcode Command Line Tools）`];
  const minos = parseMinos(lc.stdout);
  if (!minos) problems.push("读不到部署目标（LC_BUILD_VERSION minos）");
  else if (!sameVersion(minos, variant.minMacos))
    problems.push(`部署目标 minos=${minos}，${variant.id} 变体应为 ${variant.minMacos}`);
  if (variant.forbiddenFrameworks.length > 0) {
    const libs = spawn("otool", ["-L", file], { encoding: "utf-8" });
    if (libs.error || libs.status !== 0) return [...problems, "otool -L 失败"];
    for (const lib of parseLinkedLibraries(libs.stdout)) {
      for (const fw of variant.forbiddenFrameworks) {
        if (lib.includes(`/${fw}.framework/`))
          problems.push(`链接了 ${fw}（${variant.id} 变体不允许）`);
      }
    }
  }
  return problems;
}
