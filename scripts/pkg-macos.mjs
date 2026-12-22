#!/usr/bin/env node
/**
 * macOS PKG 封包：把 `tauri build` 产出的 `.app` 封成可分发的 `.pkg`。
 *
 * 用法：`node scripts/pkg-macos.mjs [--no-relocate] <app-path> <out-pkg-path>`
 *       `node scripts/pkg-macos.mjs --fix-symlinks <app-path>`（开发包只修软链，不封包）
 *
 * 为什么需要本脚本：Tauri v2 的 macOS bundler 只产 `.app` / `.dmg`，不产 `.pkg`。
 * 发版决策已切换为分发 PKG（替代 DMG），故由 release.mjs 在 `tauri build` 之后
 * 调用本脚本，用原生 `pkgbuild` + `productbuild` 封包、`productbuild --sign` 用
 * Developer ID Installer 证书签安装包；公证 / staple 仍由 notarize-macos.mjs 负责。
 *
 * 时序（与 docs/MacOS-only/pkg打包.md 对齐）：
 *   1. `tauri build` 已经用 Developer ID Application 签好 `.app` 内部二进制 +
 *      `.app` 自身（捆绑 CPython 由 release.mjs 预签名）。
 *   2. `pkgbuild --component <app> --install-location /Applications` → 中间 component pkg
 *      （组件标识符 = `.app` 的 CFBundleIdentifier）。
 *   3. `productbuild --synthesize` → distribution.xml，改写为单一目标架构
 *      （`STABLEDGE_MACOS_TARGET`，不设 = 本机）+ `allowed-os-versions`（保护清单 §38）；
 *      `productbuild --distribution`
 *      （signed 时带 `--sign <Developer ID Installer CN>`）→ 最终分发 pkg。
 *   4. release.mjs 接着调 notarize-macos.mjs 对该 pkg 做 notarytool submit + stapler staple。
 *
 * 签名凭据安全（与 release.mjs / notarize-macos.mjs 同模型）：
 *   - `APPLE_DEVELOPER_ID_INSTALLER` 是安装包签名证书的 CN（公开值），作为
 *     `productbuild --sign` 的实参；私钥在 macOS keychain，不进程参数、不落盘。
 *   - 与 Developer ID Application（签 `.app`）是两张不同证书，缺 Installer 证书时
 *     无法产出签名 / 可公证 PKG。
 *
 * `STABLEDGE_RELEASE_SIGNED` 三态（与 release.mjs::resolveSigningMode 对齐）：
 *   - 未设：有 Installer 证书 ENV 则签，缺则产无签名 pkg（便于本机验流程）；
 *   - `=0`：强制不签（即便 ENV 齐）；
 *   - `=1`：强制签——缺 `APPLE_DEVELOPER_ID_INSTALLER` 立即 hard fail。
 */

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describeMacosTarget, MacosTargetError, resolveMacosTarget } from "./macos-target.mjs";
import { restrictDistribution, verifyDistribution } from "./pkg-macos-distribution.mjs";

// 安装目标目录：macOS 应用标准安装位置。
const INSTALL_LOCATION = "/Applications";
// 中间 component pkg 文件名（落在临时目录，distribution.xml 按此名引用）。
const COMPONENT_PKG_NAME = "component.pkg";
const DISTRIBUTION_XML_NAME = "distribution.xml";

function info(msg) {
  console.log(`[pkg-macos] ${msg}`);
}
function die(msg, code = 1) {
  console.error(`[pkg-macos] FAIL: ${msg}`);
  process.exit(code);
}

/** 仓库根（本脚本在 scripts/ 下）。 */
function repoRoot() {
  return path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
}

/**
 * 最低系统版本的单一来源：tauri.macos.conf.json 的 `bundle.macOS.minimumSystemVersion`
 * （同时决定 .app 的 LSMinimumSystemVersion 与 MACOSX_DEPLOYMENT_TARGET）。缺了就失败，
 * 不让 PKG 与 .app 的下限各自漂移。
 */
function readMinimumSystemVersion() {
  const conf = JSON.parse(
    fs.readFileSync(path.join(repoRoot(), "src-tauri", "tauri.macos.conf.json"), "utf-8"),
  );
  const min = conf?.bundle?.macOS?.minimumSystemVersion;
  if (typeof min !== "string" || !min) {
    die("tauri.macos.conf.json 缺少 bundle.macOS.minimumSystemVersion（保护清单 §38）");
  }
  return min;
}

/**
 * 保护清单 §38：把 synthesize 出的 Distribution 收成单一目标架构 + 最低系统版本，写回后读回校验。
 * 目标架构来自 `STABLEDGE_MACOS_TARGET`（release.mjs 透传环境），不设 = 本机。
 */
function restrictDistributionFile(distXml, target, minOsVersion) {
  const opts = { hostArchitectures: target.hostArchitectures, minOsVersion };
  let xml;
  try {
    xml = restrictDistribution(fs.readFileSync(distXml, "utf-8"), opts);
  } catch (e) {
    die(`改写 distribution.xml 失败：${e.message}`);
  }
  fs.writeFileSync(distXml, xml, "utf-8");
  const problem = verifyDistribution(fs.readFileSync(distXml, "utf-8"), opts);
  if (problem) die(`distribution.xml 校验失败：${problem}`);
  info(`distribution: hostArchitectures=${opts.hostArchitectures} min macOS=${minOsVersion}`);
}

/** 读 package.json version，用于 pkgbuild --version。 */
function readVersion() {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot(), "package.json"), "utf-8"));
  return pkg.version;
}

/**
 * PKG 组件标识符取 `.app` 自身的 CFBundleIdentifier：正式版与内部版（identifier 不同）
 * 各自独立的安装回执，装一个不会把另一个当成升级目标覆盖掉。
 */
function readBundleIdentifier(appPath) {
  const plist = path.join(appPath, "Contents", "Info.plist");
  try {
    return execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleIdentifier", plist], {
      encoding: "utf-8",
    }).trim();
  } catch (e) {
    die(`读取 ${plist} 的 CFBundleIdentifier 失败：${e.message}`);
  }
}

/**
 * 用源码树的便携 git（保留符号链接）覆盖 `.app` 里被 Tauri 解引用的副本。
 *
 * 背景：Apple 的 git-core 用 ~140 个符号链接（`git-add -> ../../bin/git` 等）指向
 * 同一个 git 二进制以省体积。Tauri 打包 `bundle.resources` 时**会把符号链接解引用
 * 成真实副本**，导致 `.app` 里出现上百个 3.6MB 的 git 拷贝（git 目录从 ~19MB 膨胀
 * 到 ~500MB），且逐个签名（还带网络时间戳）会拖到十几分钟。
 *
 * 修法：打包前把 `.app/Contents/Resources/git` 整个替换为源码树 `resources/git`
 * 的**保留符号链接**副本（`cp -RP`）。这样最终 `.app` 回到 Apple 原始省体积布局，
 * git 照常按 argv[0] 派发子命令；随后只需签 `bin/git` + 少数真实 Mach-O 子命令。
 */
function restorePortableGitSymlinks(appPath) {
  const srcGit = path.join(repoRoot(), "src-tauri", "resources", "git");
  const appGit = path.join(appPath, "Contents", "Resources", "git");
  if (!fs.existsSync(srcGit) || !fs.existsSync(appGit)) return;
  fs.rmSync(appGit, { recursive: true, force: true });
  // cp -RP：递归、保留符号链接（不解引用）。
  run("cp", ["-RP", srcGit, appGit]);
  info("restored portable git with symlinks (deduped Tauri-dereferenced copies)");
}

/**
 * 把 `.app` 里便携 Node 的 `bin/npm` / `bin/npx` / `bin/corepack` 恢复为符号链接。
 *
 * 官方 tar 里它们是指向 `../lib/node_modules/npm/bin/npm-cli.js` 等的软链；Tauri
 * 解引用后变成脚本副本，里面的 `require('../lib/cli.js')` 按副本位置 `node/bin/`
 * 解析，找不到模块——安装后的 App 内置终端 / Agent 执行 npm、npx 直接报
 * `Cannot find module`。恢复软链后 Node 按真实路径解析，npm 自带的 package.json
 * 也让脚本按 CommonJS 加载。
 */
function restorePortableNodeSymlinks(appPath) {
  const srcBin = path.join(repoRoot(), "src-tauri", "resources", "node", "bin");
  const appBin = path.join(appPath, "Contents", "Resources", "node", "bin");
  if (!fs.existsSync(srcBin) || !fs.existsSync(appBin)) return;
  let restored = 0;
  for (const name of fs.readdirSync(srcBin)) {
    const src = path.join(srcBin, name);
    if (!fs.lstatSync(src).isSymbolicLink()) continue;
    const target = fs.readlinkSync(src);
    // 只接受包内相对链接，避免把构建机绝对路径带进安装包。
    if (path.isAbsolute(target)) die(`resources/node/bin/${name} 是绝对路径软链：${target}`);
    if (!fs.existsSync(path.resolve(appBin, target)))
      die(`.app 内缺少 node/bin/${name} 的目标：${target}`);
    const dst = path.join(appBin, name);
    fs.rmSync(dst, { force: true });
    fs.symlinkSync(target, dst);
    restored += 1;
  }
  info(`restored ${restored} portable node bin symlinks (npm / npx / corepack)`);
}

/**
 * 解析是否签名：与 notarize-macos.mjs 同三态语义，让本脚本既能被 release.mjs
 * 编排，也能本机独立跑（无证书时产无签名 pkg 验流程）。
 */
function resolveSigning() {
  const identity = process.env.APPLE_DEVELOPER_ID_INSTALLER;
  const explicit = process.env.STABLEDGE_RELEASE_SIGNED;
  if (explicit === "0") return { sign: false, identity: null };
  if (explicit === "1") {
    if (!identity) {
      die(
        "STABLEDGE_RELEASE_SIGNED=1 但缺少 APPLE_DEVELOPER_ID_INSTALLER（Developer ID Installer 证书 CN）。" +
          " 请按 docs/MacOS-only/pkg打包.md 获取并导入 Installer 证书后注入该 ENV。",
      );
    }
    return { sign: true, identity };
  }
  return { sign: Boolean(identity), identity: identity ?? null };
}

function run(cmd, args) {
  try {
    execFileSync(cmd, args, { stdio: "inherit" });
  } catch (e) {
    die(`${cmd} 失败：${e.message}`);
  }
}

// Mach-O 魔数（thin 32/64 双端序 + fat）。用于在 Resources 里挑出需要签名的
// 可执行/库，跳过普通数据文件与符号链接。
const MACHO_MAGICS = [
  [0xfe, 0xed, 0xfa, 0xce],
  [0xce, 0xfa, 0xed, 0xfe],
  [0xfe, 0xed, 0xfa, 0xcf],
  [0xcf, 0xfa, 0xed, 0xfe],
  [0xca, 0xfe, 0xba, 0xbe],
  [0xbe, 0xba, 0xfe, 0xca],
];

function isMachO(file) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(4);
    if (fs.readSync(fd, buf, 0, 4, 0) < 4) return false;
    return MACHO_MAGICS.some((m) => m.every((b, i) => buf[i] === b));
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// 是否已启用硬化运行时（codesign 把 flags 打到 stderr，含 `runtime`）。
function hasHardenedRuntime(file) {
  const r = spawnSync("codesign", ["--display", "--verbose=2", file], {
    encoding: "utf8",
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  return /flags=\S*runtime/.test(out) || /\(runtime\)/.test(out);
}

function walkFiles(dir, acc) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    // 符号链接一律跳过（git-core 大量软链指向 ../../bin/git；签名走真实目标）。
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) walkFiles(p, acc);
    else if (entry.isFile()) acc.push(p);
  }
  return acc;
}

/**
 * 补签 `.app/Contents/Resources` 下缺硬化运行时的 Mach-O，再重新封印 `.app`。
 *
 * 背景：`tauri build` 只 `--force` 重签了失效签名的二进制（如 PyInstaller 产出的
 * CPython），对**本来就带有效签名**的便携运行时（Apple Xcode `git` / Node 官方
 * `node`）不加 `--force` 跳过。其中 Apple `git` 系列是 Apple 内部签名且 **无硬化
 * 运行时**，会被 notarytool 判 Invalid（"hardened runtime not enabled"）。
 *
 * 策略：只补签**尚未硬化**的 Mach-O（用 Developer ID Application + `--options
 * runtime` + 安全时间戳）；已硬化的（Node 官方 `node` 带 JIT 授权、我们已签的
 * `python3`）**保留原签名**，避免误删 JIT 等必要 entitlement。最后对 `.app` 做一次
 * 顶层重封印，让 CodeResources 覆盖补签后的新哈希。
 */
function resignHardenedRuntime(appPath, appIdentity, resourcesChanged = false) {
  const resDir = path.join(appPath, "Contents", "Resources");
  if (!fs.existsSync(resDir)) return;
  const files = walkFiles(resDir, []);
  let resigned = 0;
  for (const f of files) {
    if (!isMachO(f)) continue;
    if (hasHardenedRuntime(f)) continue; // 保留 node/python 等已硬化签名
    run("codesign", ["--force", "--options", "runtime", "--timestamp", "--sign", appIdentity, f]);
    resigned += 1;
  }
  info(`resigned ${resigned} non-hardened Mach-O under Resources (runtime enabled)`);
  if (resigned > 0 || resourcesChanged) {
    // 顶层重封印：补签改了嵌套二进制、或恢复软链改了资源布局，都需重算 .app 的 CodeResources 密封。
    // --force 会丢掉 tauri build 签上的 entitlements，必须保留（check-bundle 会核对）。
    run("codesign", [
      "--force",
      "--options",
      "runtime",
      "--preserve-metadata=entitlements",
      "--timestamp",
      "--sign",
      appIdentity,
      appPath,
    ]);
    info("re-sealed .app after resigning nested binaries");
  }
}

function main() {
  if (process.platform !== "darwin") {
    die(`本脚本仅支持 darwin（macOS），当前 platform=${process.platform}。`, 2);
  }
  // 开发包（`tauri build --debug`）不走封包，也要修软链，否则内置终端的 npm / npx 不可用。
  // 只改布局不签名：调用方随后自行 ad-hoc 签名。
  if (process.argv[2] === "--fix-symlinks") {
    const target = process.argv[3];
    if (!target || !fs.existsSync(target)) die("usage: pkg-macos.mjs --fix-symlinks <app-path>", 2);
    restorePortableGitSymlinks(target);
    restorePortableNodeSymlinks(target);
    return;
  }
  const positional = process.argv.slice(2).filter((a) => a !== "--no-relocate");
  // 默认组件可重定位：Installer 发现本机已登记同 identifier 的 .app（哪怕在构建目录里）
  // 就原地覆盖它，不装进 /Applications。内部版在构建机上装，必须关掉。
  const relocatable = !process.argv.includes("--no-relocate");
  const appPath = positional[0];
  const outPkgPath = positional[1];
  if (!appPath || !outPkgPath) {
    die(
      "usage: pkg-macos.mjs [--no-relocate] <app-path> <out-pkg-path> | --fix-symlinks <app-path>",
      2,
    );
  }
  if (!fs.existsSync(appPath) || !fs.statSync(appPath).isDirectory()) {
    die(`.app 不存在或不是目录：${appPath}`);
  }

  const version = readVersion();
  const pkgIdentifier = readBundleIdentifier(appPath);
  const { sign, identity } = resolveSigning();
  let target;
  try {
    target = resolveMacosTarget();
  } catch (e) {
    if (!(e instanceof MacosTargetError)) throw e;
    die(e.message);
  }
  const minOsVersion = readMinimumSystemVersion();
  info(
    `packaging ${appPath} → ${outPkgPath} (identifier=${pkgIdentifier}, version=${version}, sign=${sign}, relocatable=${relocatable}, target=${describeMacosTarget(target)})`,
  );

  // 先修复 Tauri 对便携 git 符号链接的解引用膨胀（无论签不签都做，保持包体小）。
  restorePortableGitSymlinks(appPath);
  restorePortableNodeSymlinks(appPath);

  // 签名模式下先补签 Resources 里缺硬化运行时的便携运行时（Apple git 系列），
  // 否则 notarytool 会因 "hardened runtime not enabled" 判 Invalid。需要
  // Developer ID Application 证书 CN（签 .app 内二进制的那张，与 Installer 不同）。
  if (sign) {
    const appIdentity = process.env.APPLE_DEVELOPER_ID_APPLICATION;
    if (!appIdentity) {
      die(
        "签名模式需要 APPLE_DEVELOPER_ID_APPLICATION（Developer ID Application 证书 CN）" +
          "来补签 Resources 便携运行时并重封印 .app。请注入该 ENV（见 docs/MacOS-only/pkg打包.md §3）。",
      );
    }
    resignHardenedRuntime(appPath, appIdentity, true);
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "stabledge-pkg-"));
  const componentPkg = path.join(workDir, COMPONENT_PKG_NAME);
  const distXml = path.join(workDir, DISTRIBUTION_XML_NAME);
  try {
    // 单组件 pkg：把 .app 安装到 /Applications。
    const common = [
      "--install-location",
      INSTALL_LOCATION,
      "--identifier",
      pkgIdentifier,
      "--version",
      version,
    ];
    if (relocatable) {
      run("pkgbuild", ["--component", appPath, ...common, componentPkg]);
    } else {
      // 关重定位只能走 --root + component plist：--component 模式不接受 plist。
      const stageRoot = path.join(workDir, "root");
      const componentPlist = path.join(workDir, "component.plist");
      fs.mkdirSync(stageRoot);
      run("ditto", [appPath, path.join(stageRoot, path.basename(appPath))]);
      run("pkgbuild", ["--analyze", "--root", stageRoot, componentPlist]);
      // 新版 pkgbuild（macOS 26）--analyze 不再写出 BundleIsRelocatable（缺省即可重定位），
      // 此时 Set 会报 "Does Not Exist"，改用 Add 写入。
      const plistText = fs.readFileSync(componentPlist, "utf8");
      const relocCmd = plistText.includes("<key>BundleIsRelocatable</key>")
        ? "Set :0:BundleIsRelocatable false"
        : "Add :0:BundleIsRelocatable bool false";
      run("/usr/libexec/PlistBuddy", ["-c", relocCmd, componentPlist]);
      run("pkgbuild", [
        "--root",
        stageRoot,
        "--component-plist",
        componentPlist,
        ...common,
        componentPkg,
      ]);
    }

    // 合成 distribution，再产最终分发 pkg（Developer ID 分发推荐 product archive 形态）。
    run("productbuild", ["--synthesize", "--package", componentPkg, distXml]);
    restrictDistributionFile(distXml, target, minOsVersion);

    fs.mkdirSync(path.dirname(outPkgPath), { recursive: true });
    const productArgs = [
      "--distribution",
      distXml,
      "--package-path",
      workDir,
      ...(sign ? ["--sign", identity] : []),
      outPkgPath,
    ];
    run("productbuild", productArgs);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }

  if (!fs.existsSync(outPkgPath)) {
    die(`productbuild 未产出目标 pkg：${outPkgPath}`);
  }
  info(`PKG OK${sign ? " (signed)" : " (unsigned)"} · ${outPkgPath}`);
}

main();
