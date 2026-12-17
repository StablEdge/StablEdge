#!/usr/bin/env node
// 纯终端宿主 stabledge-host（方案 C 第 2 步）的依赖核对：按 `--no-default-features` 解析宿主
// crate 的普通依赖树（全部目标平台），里面不许出现 tauri / WebView / GTK / 录音 / 系统通知相关的 crate。
//
// 用法：node scripts/check-host-deps.mjs
//   跑 `cargo tree -p agent-desktop --no-default-features -e normal --target all`；
//   只解析依赖，不编译。`--target all` 要读各平台依赖的清单，第一次跑可能要联网拉 crate 元数据。
// 退出码：0 干净；1 有禁用的 crate（逐个列出，并给出反查命令）；2 cargo tree 本身失败。
// 单测：scripts/check-host-deps.test.mjs。

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LOG = "[check:host-deps]";
export const HOST_PACKAGE = "agent-desktop";
export const EXIT_FORBIDDEN = 1;
export const EXIT_CARGO_FAILED = 2;

/**
 * 纯终端宿主不许链接的 crate：名字精确匹配，带 `*` 的按前缀匹配。
 * tauri 全家（运行时、窗口 tao、菜单 muda、各插件）、WebView（wry、webview2-com、webkit2gtk）、
 * GTK，录音的 cpal（听写只在图形版的 `dictation` feature 里），以及 Windows toast 通知库
 * tauri-winrt-notification（只有图形版发系统通知，挂在 `gui` 上）。
 */
export const FORBIDDEN_CRATES = Object.freeze([
  "tauri",
  "tauri-runtime*",
  "tao",
  "muda",
  "wry",
  "webview2-com",
  "gtk",
  "webkit2gtk",
  "cpal",
  "tauri-plugin-*",
  "tauri-winrt-notification",
]);

/** cargo tree 的参数（相对仓库根的清单路径）。 */
export function cargoTreeArgs() {
  return [
    "tree",
    "--manifest-path",
    "src-tauri/Cargo.toml",
    "-p",
    HOST_PACKAGE,
    "--no-default-features",
    "-e",
    "normal",
    "--target",
    "all",
    "--prefix",
    "none",
  ];
}

/** 名字是否在禁用名单里。 */
export function isForbidden(name, patterns = FORBIDDEN_CRATES) {
  return patterns.some((pattern) =>
    pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern,
  );
}

/**
 * `cargo tree --prefix none` 的输出 → 出现过的 crate 名（去重、保持首次出现的顺序）。
 * 每行形如 `name v1.2.3 (路径或注记) (*)`；空行和 cargo 的提示行跳过。
 */
export function crateNames(treeText) {
  const names = [];
  const seen = new Set();
  for (const raw of treeText.split(/\r?\n/)) {
    const match = /^([A-Za-z0-9_-]+) v\d/.exec(raw.trim());
    if (!match || seen.has(match[1])) continue;
    seen.add(match[1]);
    names.push(match[1]);
  }
  return names;
}

/** 依赖树里命中禁用名单的 crate 名。 */
export function forbiddenHits(treeText, patterns = FORBIDDEN_CRATES) {
  return crateNames(treeText).filter((name) => isForbidden(name, patterns));
}

/** 命中某个 crate 时给出的反查命令：看是谁把它拉进来的。 */
export function invertCommand(name) {
  return `cargo tree --manifest-path src-tauri/Cargo.toml -p ${HOST_PACKAGE} --no-default-features -e normal --target all -i ${name}`;
}

function cargoEnv() {
  const env = { ...process.env };
  const home = process.platform === "win32" ? process.env.USERPROFILE : process.env.HOME;
  const cargoBin = join(home ?? "", ".cargo", "bin");
  // 与 run-cargo.mjs 一样按现有键名（Windows 上通常是 `Path`）原地更新。
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  if (existsSync(cargoBin)) {
    env[pathKey] = env[pathKey] ? `${cargoBin}${delimiter}${env[pathKey]}` : cargoBin;
  }
  return env;
}

function main() {
  const result = spawnSync("cargo", cargoTreeArgs(), {
    cwd: REPO,
    encoding: "utf8",
    env: cargoEnv(),
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error || result.status !== 0) {
    const detail = result.error?.message ?? String(result.stderr ?? "").trim();
    console.error(`${LOG} cargo tree 失败：${detail}`);
    process.exit(EXIT_CARGO_FAILED);
  }
  const names = crateNames(result.stdout);
  const hits = forbiddenHits(result.stdout);
  if (hits.length > 0) {
    for (const name of hits) {
      console.error(`${LOG} FAIL: 纯终端宿主的依赖树里有 ${name}；反查：${invertCommand(name)}`);
    }
    process.exit(EXIT_FORBIDDEN);
  }
  console.log(`${LOG} OK · ${names.length} 个 crate，没有 ${FORBIDDEN_CRATES.join(" / ")}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
