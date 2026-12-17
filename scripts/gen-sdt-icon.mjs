#!/usr/bin/env node
// .sdt 主题包文件图标：从 src-tauri/icons/sdt.svg 生成
//   - src-tauri/icons/sdt.ico（16/24/32/48/64/256，Windows 安装包 DefaultIcon 用）
//   - src-tauri/icons/sdt/48x48.png、128x128.png、256x256.png（Linux 打包用）
// 只用仓库已有依赖：@tauri-apps/cli 的 `tauri icon`（内部用 resvg 渲染 SVG）。
// 产物提交进仓库，构建时不生成；改了 SVG 手动重跑一次即可。
//
// 用法：node scripts/gen-sdt-icon.mjs [--preview <256px 预览 PNG 的输出路径>]

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ICONS_DIR = join(ROOT, "src-tauri", "icons");
const SOURCE_SVG = join(ICONS_DIR, "sdt.svg");
const ICO_TARGET = join(ICONS_DIR, "sdt.ico");
const LINUX_DIR = join(ICONS_DIR, "sdt");
const LINUX_SIZES = [48, 128, 256];
const PREVIEW_SIZE = 256;
const TAURI_CLI = join(ROOT, "node_modules", "@tauri-apps", "cli", "tauri.js");
// `tauri icon` 默认产出的 icon.ico 正好是 16/24/32/48/64/256 六档。
const TAURI_ICO_NAME = "icon.ico";
const PREVIEW_FLAG = "--preview";

export function pngName(size) {
  return `${size}x${size}.png`;
}

export function parsePreviewArg(argv) {
  const index = argv.indexOf(PREVIEW_FLAG);
  if (index < 0) return null;
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${PREVIEW_FLAG} 后面要跟输出路径`);
  return resolve(value);
}

function runTauriIcon(outputDir, extraArgs) {
  const result = spawnSync(
    process.execPath,
    [TAURI_CLI, "icon", SOURCE_SVG, "-o", outputDir, ...extraArgs],
    {
      cwd: ROOT,
      stdio: "inherit",
    },
  );
  if (result.status !== 0) {
    throw new Error(`tauri icon 失败（退出码 ${result.status}）`);
  }
}

function main() {
  const preview = parsePreviewArg(process.argv.slice(2));
  if (!existsSync(TAURI_CLI)) throw new Error(`找不到 ${TAURI_CLI}，先 npm install`);
  const workDir = mkdtempSync(join(tmpdir(), "sdt-icon-"));
  try {
    const icoDir = join(workDir, "ico");
    runTauriIcon(icoDir, []);
    copyFileSync(join(icoDir, TAURI_ICO_NAME), ICO_TARGET);

    const pngDir = join(workDir, "png");
    runTauriIcon(pngDir, ["-p", LINUX_SIZES.join(",")]);
    mkdirSync(LINUX_DIR, { recursive: true });
    for (const size of LINUX_SIZES) {
      copyFileSync(join(pngDir, pngName(size)), join(LINUX_DIR, pngName(size)));
    }
    if (preview) {
      mkdirSync(dirname(preview), { recursive: true });
      copyFileSync(join(pngDir, pngName(PREVIEW_SIZE)), preview);
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
  console.log(
    `[gen-sdt-icon] 已生成 ${ICO_TARGET} 和 ${LINUX_DIR}${preview ? `，预览 ${preview}` : ""}`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
