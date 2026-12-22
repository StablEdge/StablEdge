#!/usr/bin/env node
/**
 * macOS 专用（保护清单 §46，pkg打包.md §9.9）：用 pkg-macos 修好后的 `.app` 重做 updater 包
 * `StablEdge.app.tar.gz`，并重签 `.sig`。
 *
 * 背景：Tauri 在 `tauri build` 里就把 `.app` 打成了 updater 包，那时 Resources 里的软链已被解引用：
 * `node/bin/npm`、`npx` 成了 54 字节的脚本副本，`require('../lib/cli.js')` 按 `node/bin/` 解析，
 * 自动更新后的用户在内置终端 / Agent 里跑 npm、npx 直接 `Cannot find module`；便携 git 也膨胀成
 * 实体副本（包体翻倍）。`pkg-macos` 只修了 PKG 里的那份 `.app`（恢复软链、加固、re-seal，随 PKG 公证）。
 * 这里在 PKG 封包之后，用同一份 `.app` 重新打包，updater 包与 PKG 内容一致，CDHash 也被公证覆盖。
 *
 * 用法：
 *   node scripts/macos-updater-archive.mjs <app-path> [<out-archive>]   重做并重签（需 TAURI_SIGNING_PRIVATE_KEY）
 *   node scripts/macos-updater-archive.mjs --verify <archive> <app-path>  只校验（check-bundle 也调用）
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** 必须是指向包内的相对软链，否则自动更新后 npm / npx 跑不起来。 */
export const NODE_BIN_SYMLINKS = ["npm", "npx"];

function info(msg) {
  console.log(`[macos-updater-archive] ${msg}`);
}

function die(msg) {
  console.error(`[macos-updater-archive] FAIL: ${msg}`);
  process.exit(1);
}

/**
 * bsdtar 参数：不带 AppleDouble（`._*`）、扩展属性和 ACL——updater（tar crate）解包时不认它们，
 * 带进去只会多出垃圾文件；路径以 `<App>.app/` 开头（updater 解包时跳过第一段）。
 */
export function tarCreateArgs(appPath, outArchive) {
  return [
    "--no-xattrs",
    "--no-mac-metadata",
    "--no-acls",
    "-czf",
    outArchive,
    "-C",
    path.dirname(appPath),
    path.basename(appPath),
  ];
}

/** 统计目录树里的软链（不跟随）。 */
export function countSymlinks(root) {
  let count = 0;
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) count += 1;
      else if (entry.isDirectory()) stack.push(path.join(dir, entry.name));
    }
  }
  return count;
}

function isRelativeSymlink(p) {
  try {
    return (
      fs.lstatSync(p).isSymbolicLink() && !path.isAbsolute(fs.readlinkSync(p)) && fs.existsSync(p)
    );
  } catch {
    return false;
  }
}

/** `.app` 内便携 Node 的 npm / npx 是否为指向包内、目标存在的相对软链；返回问题列表。 */
export function nodeBinSymlinkProblems(appPath) {
  const bin = path.join(appPath, "Contents", "Resources", "node", "bin");
  if (!fs.existsSync(path.join(bin, "node"))) return [];
  return NODE_BIN_SYMLINKS.filter((name) => !isRelativeSymlink(path.join(bin, name))).map(
    (name) => `node/bin/${name} 不是指向包内的相对软链（被解引用？）`,
  );
}

/**
 * 校验 updater 包：解到临时目录后，软链数量与 `.app` 一致、npm / npx 是软链；
 * `.sig` 不早于 tar.gz（防止重做了包却留着旧签名）；`codesign` 为真时验签名封印。
 */
export function verifyUpdaterArchive(archive, appPath, { codesign = false } = {}) {
  const problems = [];
  const sig = `${archive}.sig`;
  if (!fs.existsSync(archive)) return [`updater 包不存在：${archive}`];
  if (!fs.existsSync(sig)) problems.push(`缺少 ${path.basename(sig)}`);
  else if (fs.statSync(sig).mtimeMs < fs.statSync(archive).mtimeMs) {
    problems.push(`${path.basename(sig)} 早于 tar.gz（重做包后未重签？）`);
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "stabledge-updater-verify-"));
  try {
    const r = spawnSync("tar", ["-xzf", archive, "-C", tmp], { encoding: "utf-8" });
    if (r.status !== 0) return [...problems, `解包失败：${(r.stderr || "").trim()}`];
    const extracted = path.join(tmp, path.basename(appPath));
    if (!fs.existsSync(extracted)) {
      return [...problems, `包内没有 ${path.basename(appPath)}（路径前缀不对？）`];
    }
    problems.push(...nodeBinSymlinkProblems(extracted).map((p) => `updater 包内 ${p}`));
    const inApp = countSymlinks(appPath);
    const inArchive = countSymlinks(extracted);
    if (inApp !== inArchive) {
      problems.push(
        `updater 包内软链 ${inArchive} 个，.app 里 ${inApp} 个（包不是用修好的 .app 打的？）`,
      );
    }
    if (codesign) {
      const v = spawnSync("codesign", ["--verify", "--deep", "--strict", extracted], {
        encoding: "utf-8",
      });
      if (v.status !== 0) {
        problems.push(
          `updater 包内 .app 签名校验失败：${(v.stderr || "").trim().split("\n").pop()}`,
        );
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return problems;
}

function rebuild(appPath, outArchive) {
  if (!fs.existsSync(appPath) || !fs.statSync(appPath).isDirectory()) {
    die(`.app 不存在或不是目录：${appPath}`);
  }
  const appProblems = nodeBinSymlinkProblems(appPath);
  if (appProblems.length > 0) {
    die(`.app 软链还没修好，先跑 pkg-macos：${appProblems.join("；")}`);
  }
  if (!process.env.TAURI_SIGNING_PRIVATE_KEY && !process.env.TAURI_SIGNING_PRIVATE_KEY_PATH) {
    die("缺少 TAURI_SIGNING_PRIVATE_KEY（或 _PATH），无法重签 updater 包。");
  }
  const sig = `${outArchive}.sig`;
  const partial = `${outArchive}.partial`;
  fs.rmSync(partial, { force: true });
  const tar = spawnSync("tar", tarCreateArgs(appPath, partial), {
    stdio: "inherit",
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  if (tar.status !== 0) die(`tar 退出 ${tar.status}`);
  // 旧签名先删，签名失败时不会留下与新包不匹配的 .sig。
  fs.rmSync(sig, { force: true });
  fs.renameSync(partial, outArchive);
  const signed = spawnSync("npx", ["tauri", "signer", "sign", outArchive], {
    cwd: DESKTOP_ROOT,
    stdio: ["ignore", "inherit", "inherit"],
    // 未设口令时 CLI 会交互等待；无口令私钥显式传空串。
    env: {
      ...process.env,
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "",
    },
  });
  if (signed.status !== 0 || !fs.existsSync(sig))
    die(`tauri signer sign 失败（退出 ${signed.status}）`);
  const sizeMb = (fs.statSync(outArchive).size / 1024 / 1024).toFixed(1);
  info(`rebuilt ${outArchive}（${sizeMb} MB）并重签 ${path.basename(sig)}`);
  const problems = verifyUpdaterArchive(outArchive, appPath);
  if (problems.length > 0) die(problems.join("；"));
  info(`verified: npm / npx 软链与 .app 一致（${countSymlinks(appPath)} 个软链）`);
}

function main() {
  if (process.platform !== "darwin") die(`仅支持 darwin，当前 ${process.platform}`);
  const [first, second, third] = process.argv.slice(2);
  if (first === "--verify") {
    if (!second || !third) die("usage: macos-updater-archive.mjs --verify <archive> <app-path>");
    const problems = verifyUpdaterArchive(second, third, { codesign: true });
    if (problems.length > 0) die(problems.join("；"));
    info("OK");
    return;
  }
  if (!first) die("usage: macos-updater-archive.mjs <app-path> [<out-archive>]");
  rebuild(first, second ?? `${first}.tar.gz`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
