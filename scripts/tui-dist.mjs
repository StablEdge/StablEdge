#!/usr/bin/env node
// 终端版 stabledge-tui 的可分发包：一个目录 + 归档（Windows .zip，其他 .tar），名字是
// `stabledge-tui-<version>-windows-x64`；`--flavor me` 出 StablEdge Me 的包
// `stabledge-me-tui-<version>-windows-x64`（形态差异见 tui-dist-flavor.mjs）。
//
// 不跑前端构建、不出安装器：拿编好的 stabledge-tui 与纯终端宿主 stabledge-host 二进制，再按
// tauri.conf.json 的 bundle.externalBin / bundle.resources 清单把运行时（sidecar、python、node、git、
// wt…）照安装后的布局拷到它旁边——宿主在 release 下就是按「exe 同目录」找这些东西的。清单
// 只有 tauri.conf.json 一份，这里不另抄；纯终端包只去掉要屏幕的资源、补上图形版不带的随包
// Windows Terminal（Q-296，terminalResourceEntries / TERMINAL_ONLY_RESOURCES）。
//
// 用法：
//   node scripts/tui-dist.mjs [--flavor team|me] [--release [--store]] [--no-sign] [--skip-build]
//                             [--target-dir <cargo target>] [--runtime-from <src-tauri 目录>]
//                             [--out <输出目录>]
//   --release       正式包：zip 用 deflate 压缩，打包前签名 / 验签（见下）；隐含 --skip-build。
//                   不带时是内部测试包：只存不压、不签名。
//                   **正式发版的 zip 必须压缩**（用户 12-01 定）：只带 --release，不要带 --store。
//   --store         只能与 --release 合用：签名的测试包（preview 等）。构建、签 / 验同 --release，
//                   只是 zip 只存不压，省掉 deflate 的时间；正式发版不要带。产物同名。
//                   单用报错（不带 --release 的内部包本来就只存不压）。
//   --no-sign       与 --release 合用：跳过签名与验签（只在没有证书的机器上试打包用）。
//   --skip-build    不编译，直接用 --target-dir 里已有的 tui-client/release/stabledge-tui 与
//                   no-gui/release/stabledge-host。不带（且不是 --release）时先跑：
//                   STABLEDGE_APP_VERSION=<tauri.conf version> node scripts/run-cargo.mjs build --release
//                        --manifest-path tui/Cargo.toml --features client-bin --bin stabledge-tui
//                        --target-dir <target-dir>/tui-client
//                   node scripts/run-cargo.mjs build --release --manifest-path src-tauri/Cargo.toml
//                        --no-default-features --features terminal-host --bin stabledge-host
//                        --target-dir <target-dir>/no-gui
//                   （终端版是纯客户端，不链宿主库；宿主不开 gui feature。各自单独的 target 子目录，
//                   免得互相冲缓存）。--release 时客户端用安装包那次 release.mjs 编好、签好的那份；
//                   宿主不是 tauri build 的产物，要先用上面第二条单独编好。
//   --target-dir    默认 $CARGO_TARGET_DIR 或 src-tauri/target（同 scripts/target-dir.mjs）
//   --runtime-from  运行时从哪个 src-tauri 拿（默认本仓库）。工作树里 resources/ 只有占位；
//                   正式出包指向签名配置下的主仓 src-tauri，且 --target-dir 指向安装包那次
//                   tauri build 的产物目录：终端版与安装包是同一次编译、同一份 sidecar。
//   --out           默认 dist-tui/
//   --flavor        默认 team。me：配置叠 tauri.me.conf.json，客户端、宿主都多开 `me` feature、编在
//                   <target-dir>/me/ 下；zip 根放 LICENSE、NOTICE（export/me-root/）。不带 --release 时
//                   没有 `-me` 名字的 sidecar / connector 就取团队版名字的源，拷进包里叫 `-me`；--release
//                   只取 build-me 那次 tauri build 已签名的 `-me` 副本。Me 的终端客户端不在图形安装包里，
//                   --release 前要先按上面两条 cargo 命令（加 me feature、编译根 <target-dir>/me）编好。
//
// 签名（Windows + --release）：
//   - stabledge-host.exe：不是 tauri build 的产物，没签就由本脚本签（同下一条的脚本签法）。
//   - stabledge-tui.exe：先验；安装包那次 release.mjs 已在 bundler 之前就地签过就直接用，
//     没签就由本脚本用 scripts/windows-sign.mjs（同一套 signtool 参数与证书）签拷进包里的那份，
//     签完再验。
//   - agent-sidecar.exe、channel-connector.exe（externalBin）：**取 tauri 打包后已签名的副本**
//     （bundler 在 build 阶段就地签 --runtime-from/binaries/ 下的源文件），本脚本只验不签；
//     验不过直接失败，说明 --runtime-from 指错了或那次 tauri build 没签名。
//   - python / node / git / ripgrep / ffmpeg / wt（Windows Terminal 便携版，Microsoft 签名）等
//     第三方自带签名的 exe 不重签、不验。
// 打完打印归档的 sha256。出包后用 scripts/check-tui-dist.mjs 验包。

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { resolveTargetDir } from "./target-dir.mjs";
import {
  archiveArgs,
  archiveExt,
  clientBinaryPath,
  clientBuildArgs,
  clientBuildEnv,
  DEFAULT_OUT,
  externalBins,
  hostBinaryPath,
  hostBuildArgs,
  markerFiles,
  ownExecutables,
  parseDistArgs,
  README_NAME,
  sha256FileSync,
  terminalResourceEntries,
  ZIP_DEFLATE,
  zipCompression,
} from "./tui-dist-lib.mjs";
import {
  flavorConf,
  flavorDistName,
  flavorReadme,
  flavorTargetDir,
  licenseEntries,
  ME,
  sourceOrTeamFallback,
  splitFlavorArg,
  withFlavorFeatures,
} from "./tui-dist-flavor.mjs";
import { forbiddenImports, parsePeImports } from "./check-host-imports.mjs";
import { signWindowsFile, verifyWindowsFile, WINDOWS_SIGN_ENV } from "./windows-sign.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC_TAURI = path.join(REPO, "src-tauri");
const PLATFORM = process.platform;
const IS_WINDOWS = PLATFORM === "win32";
const SIGN_LABEL = "tui-dist";

function hostTriple() {
  const info = execFileSync("rustc", ["-vV"], { encoding: "utf8" });
  const line = info.split(/\r?\n/).find((l) => l.startsWith("host: "));
  if (!line) throw new Error("rustc -vV 没给出 host 三元组");
  return line.slice("host: ".length).trim();
}

function runCargo(args, env = process.env) {
  execFileSync(process.execPath, [path.join(REPO, "scripts", "run-cargo.mjs"), ...args], {
    cwd: REPO,
    stdio: "inherit",
    env,
  });
}

function build(targetDir, version, flavor) {
  runCargo(withFlavorFeatures(clientBuildArgs(targetDir), flavor), clientBuildEnv(version));
  runCargo(withFlavorFeatures(hostBuildArgs(targetDir), flavor));
}

function copyEntry(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true, dereference: true, force: true });
}

/** 按 ownExecutables 的分工签名 / 验签；失败抛错（不打出未签名的正式包）。 */
function signOwnExecutables(stage, conf) {
  for (const { rel, signedBy } of ownExecutables(conf, PLATFORM)) {
    const file = path.join(stage, rel);
    if (!fs.existsSync(file)) throw new Error(`包里缺 ${rel}，无法签名`);
    if (verifyWindowsFile(file) === 0) {
      console.log(`[${SIGN_LABEL}] ${rel} 签名有效`);
      continue;
    }
    if (signedBy !== "script") {
      throw new Error(
        `${rel} 没有有效签名：应取 tauri build 已签名的副本（检查 --runtime-from 与那次构建是否签名）`,
      );
    }
    const missing = WINDOWS_SIGN_ENV.filter((key) => !process.env[key]);
    if (missing.length > 0) throw new Error(`签 ${rel} 缺环境变量：${missing.join(", ")}`);
    if (signWindowsFile(file, { label: SIGN_LABEL }) !== 0) throw new Error(`签名失败：${rel}`);
    if (verifyWindowsFile(file) !== 0) throw new Error(`签完验签不过：${rel}`);
    console.log(`[${SIGN_LABEL}] ${rel} 已签名并验过`);
  }
}

function main() {
  const { flavor, rest } = splitFlavorArg(process.argv.slice(2));
  const options = parseDistArgs(rest, {
    targetDir: resolveTargetDir(REPO),
    runtimeFrom: SRC_TAURI,
    out: path.join(REPO, DEFAULT_OUT),
  });
  const started = Date.now();
  const conf = flavorConf(SRC_TAURI, flavor);
  const targetDir = flavorTargetDir(options.targetDir, flavor);
  const triple = hostTriple();
  if (!options.skipBuild) build(targetDir, conf.version, flavor);
  const binary = clientBinaryPath(targetDir, PLATFORM);
  if (!fs.existsSync(binary)) {
    const releaseHint =
      flavor.id === ME
        ? `正式包先单独编客户端：node scripts/run-cargo.mjs ${withFlavorFeatures(clientBuildArgs(targetDir), flavor).join(" ")}`
        : "正式包先跑安装包的 release.mjs";
    const hint = options.release ? releaseHint : "去掉 --skip-build 先编";
    throw new Error(`没找到 ${binary}；${hint}`);
  }
  const hostBinary = hostBinaryPath(targetDir, PLATFORM);
  if (!fs.existsSync(hostBinary)) {
    const args = withFlavorFeatures(hostBuildArgs(targetDir), flavor);
    const command = `node scripts/run-cargo.mjs ${args.join(" ")}`;
    const hint = options.release ? `正式包先单独编宿主：${command}` : "去掉 --skip-build 先编";
    throw new Error(`没找到 ${hostBinary}；${hint}`);
  }
  // 宿主常规导入里不许有 user32 / gdi32（应走 /DELAYLOAD），签名和打包前对实际产物查一次。
  if (IS_WINDOWS) {
    const banned = forbiddenImports(parsePeImports(fs.readFileSync(hostBinary)));
    if (banned.length > 0) {
      throw new Error(
        `${hostBinary} 的常规导入里有 ${banned.join(", ")}；应在 build_host.rs 里改成 /DELAYLOAD`,
      );
    }
  }
  const name = flavorDistName(flavor, conf.version, PLATFORM);
  const stage = path.join(options.out, name);
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });

  copyEntry(binary, path.join(stage, path.basename(binary)));
  copyEntry(hostBinary, path.join(stage, path.basename(hostBinary)));
  const missing = [];
  const entries = [
    ...externalBins(conf, options.runtimeFrom, triple, PLATFORM),
    ...terminalResourceEntries(conf, options.runtimeFrom, PLATFORM),
    ...licenseEntries(REPO, flavor),
  ];
  for (const entry of entries) {
    const { to } = entry;
    // Me 的内部包：没有 `-me` 名字的 sidecar / connector 时取团队版名字的源（同一份产物），
    // 拷进包里仍叫 `-me`；不在 --runtime-from 里改名落盘。正式包只认 build-me 已签名的 `-me` 副本。
    const from = options.release
      ? entry.from
      : sourceOrTeamFallback(entry.from, flavor, fs.existsSync);
    if (!fs.existsSync(from)) {
      missing.push(path.relative(options.runtimeFrom, from));
      continue;
    }
    copyEntry(from, path.join(stage, to));
  }
  fs.writeFileSync(
    path.join(stage, README_NAME),
    flavorReadme(flavor, conf.version, PLATFORM),
    "utf8",
  );
  // 纯终端 zip 标记（exe 同级）：宿主据此不走应用内更新，见 src-tauri/src/install_source.rs。
  for (const { name: marker, text } of markerFiles(PLATFORM)) {
    fs.writeFileSync(path.join(stage, marker), text, "utf8");
  }
  if (options.release && missing.length > 0) {
    throw new Error(`正式包缺 ${missing.length} 项运行时：\n  ${missing.join("\n  ")}`);
  }
  if (options.release && IS_WINDOWS && !options.noSign) signOwnExecutables(stage, conf);
  const copiedAt = Date.now();

  const archivePath = path.join(options.out, `${name}${archiveExt(PLATFORM)}`);
  fs.rmSync(archivePath, { force: true });
  const args = archiveArgs({
    platform: PLATFORM,
    release: options.release,
    store: options.store,
    archivePath,
    parent: path.dirname(stage),
    name,
  });
  execFileSync("tar", args, { stdio: "inherit" });
  const sizeMb = (fs.statSync(archivePath).size / 1024 / 1024).toFixed(0);
  const deflated = IS_WINDOWS && zipCompression(options) === ZIP_DEFLATE;
  const mode = deflated ? "deflate 压缩" : "不压缩";
  console.log(`目录：${stage}`);
  console.log(`归档：${archivePath}（${sizeMb} MB，${mode}）`);
  console.log(`sha256：${sha256FileSync(archivePath)}`);
  console.log(
    `耗时：拷贝与签名 ${((copiedAt - started) / 1000).toFixed(1)}s，打包 ${((Date.now() - copiedAt) / 1000).toFixed(1)}s`,
  );
  if (missing.length > 0) {
    console.warn(`缺 ${missing.length} 项运行时（已跳过）：\n  ${missing.join("\n  ")}`);
    process.exitCode = 2;
  }
}

main();
