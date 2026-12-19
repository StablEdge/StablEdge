#!/usr/bin/env node
/**
 * P9-1：发版编排。
 *
 * 用法：
 *   node scripts/release.mjs            完整发版（预检 → 构建 → 打包 → 校验）
 *   node scripts/release.mjs --dry-run  仅跑预检 + 版本一致 + codegen + release config
 *
 * 步骤（按平台分叉，Linux 直接 fail）：
 *   1. 预检：Node ≥ 20 / Rust toolchain stable / Python ≥ 3.11 / tauri-cli 已装
 *   2. 版本一致：`check:version`（复用 check-structure.ts checkVersionConsistency）；
 *      随后跑 i18n 门禁 `check:i18n-keys`、`check:i18n-complete`（i18n-release-gates.mjs），任一不过即中止
 *   3. sidecar 构建：`python build.py`；按 lockfile 重装 office-worker 依赖（随包分发，装机后零联网）；
 *      把内置技能声明的 Python 依赖钉版本装进 `resources/python`（`python-skill-deps:install`），
 *      必须早于对 `resources/python` 的签名，否则现装的 `.pyd` / `.dll` 没签名、开着 SAC 的机器上加载被拦；
 *      Windows 另编并签 wfp-helper 与主题扩展 stabledge_theme_shell.dll（后者经 `--config` 登记为资源）
 *   4. pre bundle 校验：`check-bundle.mjs --pre <platform>`（源产物 + 字节头 + 体积）
 *   5. 生成产物刷新：`check:codegen`
 *   6. release 配置守门：`check:release`
 *   7. 前端构建：`npm run build`
 *   8. Tauri 打包：`tauri build`（凭据齐时通过 `--config` 注入签名相关字段）；Windows 先从 tui/
 *      开 `client-bin` 编纯客户端 stabledge-tui、签名，只给纯终端 zip 用，不进安装包（Q-296）
 *  8.5 macOS PKG 封包：`pkg-macos.mjs <app> <pkg>`（仅 darwin；Tauri 只产 .app，
 *      PKG 替代 DMG 作为分发物，signed 时用 Developer ID Installer 证书签）
 *  8b. 安装器外壳（仅 Windows + NSIS）：NSIS 包改名为内核 `…-nsis.exe`（只给 updater），
 *      以它为资源构建 installer/ 并签名，外壳占用对外的 `…-setup.exe`
 *   9. macOS 真签名后置：`notarize-macos.mjs <pkg>`（仅 darwin + 凭据齐）
 *  10. post bundle 校验：`check-bundle.mjs --post <platform>`
 *
 * macOS 目标架构（保护清单 §38，仅 darwin 生效）：
 *   - `STABLEDGE_MACOS_TARGET=aarch64|x86_64`：不设 = 本机架构、不传 `--target`（默认行为不变）；
 *     设了就给 tauri build 传 `--target <triple>`，产物在 `<target>/<triple>/release`；
 *   - `STABLEDGE_SKIP_PY_BUILD=1`：跳过 step 3 的 `python build.py`，改为校验预放的
 *     `src-tauri/binaries/{agent-sidecar,channel-connector}-<triple>` 架构；交叉编译时必须设。
 *
 * 签名 / 凭据策略（与 docs/release-signing.md 对齐）：
 *   - 默认 dry-run（不签名）；
 *   - ENV 齐 + STABLEDGE_RELEASE_SIGNED 未设 → 自动切真签名；
 *   - STABLEDGE_RELEASE_SIGNED=1 + ENV 缺 → hard fail（不允许"以为签了其实没签"）；
 *   - STABLEDGE_RELEASE_SIGNED=0 → 强制 dry-run（即便凭据齐也不签，便于 CI 验流程）。
 *
 * tauri.conf.json 不预置 signCommand / signingIdentity 占位字段；它们由本脚本
 * 在凭据齐时通过 `tauri build --config '<json>'` 临时注入，保证 dev / `npm run
 * tauri build` 直跑路径行为字节级不变（plan §P9-4 占位字段不进 git 原则）。
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  checkBinaryArch,
  describeMacosTarget,
  hostSidecarPlaceholderNames,
  MACOS_TARGET_ENV,
  resolveMacosTargetOrExit,
} from "./macos-target.mjs";
import {
  applyMacosCrossHostLinker,
  applyMacosLinkerWorkaround,
} from "./macos-linker-workaround.mjs";
import { releaseBrandOrExit } from "./brand/release-brand.mjs";
import { runReleaseI18nGates } from "./i18n-release-gates.mjs";
import {
  ENV_INSTALLED_BYTES,
  ENV_KERNEL,
  SHELL_FEATURES,
  SHELL_MANIFEST,
  SHELL_TARGET_DIR,
  installedBytes,
  nsisBundleDir,
  parseInstalledFiles,
  renameKernel,
  renderedNsiPath,
  shellBrandEnv,
  shellBuildOutput,
  windowsArtifactNames,
} from "./installer-shell-release.mjs";
import {
  THEME_SHELL_BINARY,
  THEME_SHELL_DLL,
  THEME_SHELL_MANIFEST,
  themeShellResources,
} from "./check-bundle-theme-shell.mjs";
import { BuildChannelError, resolvePackagingChannel } from "./release-channel.mjs";
import { resolveReleaseDir, resolveTargetDir } from "./target-dir.mjs";
import { bundleSignDirs } from "./sign-bundled-pe.mjs";
import {
  CLI_STAGED,
  cliBinaryPath,
  cliBuildArgs,
  cliResources,
  clientBinaryPath,
  clientBuildArgs,
  clientBuildEnv,
} from "./tui-dist-lib.mjs";
import { resolveSigningModeFor, signWindowsFile, windowsCredsPresent } from "./windows-sign.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(__dirname, "..");
const PYTHON_DIR = path.join(DESKTOP_ROOT, "python");
const WFP_HELPER_MANIFEST = path.join(DESKTOP_ROOT, "src-tauri", "wfp-helper", "Cargo.toml");

const args = new Set(process.argv.slice(2));
const DRY_RUN = args.has("--dry-run");

let hadFailure = false;
function fail(msg) {
  hadFailure = true;
  console.error(`[release] FAIL: ${msg}`);
}
function info(msg) {
  console.log(`[release] ${msg}`);
}
function step(n, title) {
  console.log(`\n[release] ===== step ${n}: ${title} =====`);
}

/**
 * 把命令行参数日志脱敏：
 * - 任何含 `--config` 的 JSON 字符串都会含 signCommand / signingIdentity 形态值。
 *   当前实现里 signCommand 已切 thumbprint object notation，args 数组里的真值
 *   都是公开字段（thumbprint / timestamp URL）；macOS signingIdentity 也是证书
 *   CN（公开）。本守门作为**双重保险**——防止后续切片不慎把 secret 拼回 args
 *   时，至少 CI 日志层先压一道。
 * - 凡是 `--config` 紧邻其后的下一个 arg，整体替换为 `<redacted: signing config>`。
 *
 * 不动其它 args；`--dry-run` / `--manifest-path` 等普通参数原样保留。
 */
function redactArgs(cmdArgs) {
  const out = [];
  for (let i = 0; i < cmdArgs.length; i++) {
    const a = cmdArgs[i];
    out.push(a);
    if (a === "--config" && i + 1 < cmdArgs.length) {
      out.push("<redacted: signing config>");
      i += 1;
    }
  }
  return out;
}

/**
 * `shell: true` 下 Node 把 cmd 与 args 拼成一整行交给 `cmd.exe /c`，带空格的
 * 词会被 cmd 从空格处切断。典型现场：`WINDOWS_SIGNTOOL_PATH` 指向
 * `C:\Program Files (x86)\Windows Kits\...\signtool.exe`，cmd 只看到
 * `C:\Program` 并报"不是内部或外部命令"。已带引号的词原样放行。
 */
function quoteForShell(word) {
  const s = String(word);
  if (!/\s/.test(s) || /^".*"$/.test(s)) return s;
  return `"${s}"`;
}

/** 执行命令并返回退出码（不在失败时退出）；run() 与 i18n 门禁共用。 */
function runStatus(label, cmd, cmdArgs, opts = {}) {
  info(`${label}: ${cmd} ${redactArgs(cmdArgs).join(" ")}`);
  const shell = process.platform === "win32";
  const r = spawnSync(
    shell ? quoteForShell(cmd) : cmd,
    shell ? cmdArgs.map(quoteForShell) : cmdArgs,
    {
      cwd: opts.cwd ?? DESKTOP_ROOT,
      env: opts.env ?? process.env,
      stdio: "inherit",
      shell,
    },
  );
  return r.status;
}

function run(label, cmd, cmdArgs, opts = {}) {
  const status = runStatus(label, cmd, cmdArgs, opts);
  if (status !== 0) {
    // 失败信息也走脱敏路径，不打 raw cmdArgs。
    fail(`${label} 退出 ${status}（cmd=${cmd} ${redactArgs(cmdArgs).join(" ")}）`);
    process.exit(1);
  }
}

/** Windows 出包只出 x64：externalBin 源文件名里的三元组。 */
const WINDOWS_TRIPLE = "x86_64-pc-windows-msvc";

function buildWfpHelper() {
  if (process.platform !== "win32") return null;
  const triple = WINDOWS_TRIPLE;
  const targetDir = path.join(DESKTOP_ROOT, "src-tauri", "target");
  run(
    "cargo build wfp-helper",
    "node",
    [
      "scripts/run-cargo.mjs",
      "build",
      "--release",
      "--manifest-path",
      WFP_HELPER_MANIFEST,
      "--target-dir",
      targetDir,
    ],
    { cwd: DESKTOP_ROOT },
  );
  const source = path.join(targetDir, "release", "stabledge-wfp-helper.exe");
  const destination = path.join(
    DESKTOP_ROOT,
    "src-tauri",
    "binaries",
    `stabledge-wfp-helper-${triple}.exe`,
  );
  fs.copyFileSync(source, destination);
  return destination;
}

/**
 * 主题包 .sdt 的资源管理器扩展（缩略图 / 悬停提示，src-tauri/theme-shell）。独立 crate、共用宿主的
 * target 目录；产物放进 binaries/ 后由 buildTauriConfigOverride 登记成资源，装在安装根。
 */
function buildThemeShell() {
  if (process.platform !== "win32") return null;
  const targetDir = path.join(DESKTOP_ROOT, "src-tauri", "target");
  run(
    "cargo build theme-shell",
    "node",
    [
      "scripts/run-cargo.mjs",
      "build",
      "--release",
      "--manifest-path",
      path.join(DESKTOP_ROOT, THEME_SHELL_MANIFEST),
      "--target-dir",
      targetDir,
    ],
    { cwd: DESKTOP_ROOT },
  );
  const destination = path.join(DESKTOP_ROOT, THEME_SHELL_BINARY);
  fs.copyFileSync(path.join(targetDir, "release", THEME_SHELL_DLL), destination);
  return destination;
}

const packageVersion = () =>
  JSON.parse(fs.readFileSync(path.join(DESKTOP_ROOT, "package.json"), "utf-8")).version;

/**
 * I4：NSIS 包连同 `.sig` 改名为内核 `…-nsis.exe`（只给 updater，字节不动，`.sig` 照样有效），
 * 以它为资源构建安装器外壳并签名，外壳占用对外的 `…-setup.exe`。内核已由 bundler 签过，
 * 这里不再签它：补签会改字节，updater 的 `.sig` 就对不上了。细节见 installer-shell-release.mjs。
 */
function buildInstallerShell(signed, brand) {
  const releaseDir = resolveReleaseDir(DESKTOP_ROOT);
  const nsisDir = nsisBundleDir(releaseDir);
  const names = windowsArtifactNames(packageVersion());
  let kernel;
  let bytes;
  try {
    kernel = renameKernel(nsisDir, names);
    const nsi = fs.readFileSync(renderedNsiPath(releaseDir), "utf-8");
    bytes = installedBytes(parseInstalledFiles(nsi));
  } catch (e) {
    fail(`准备安装器外壳失败：${e.message}`);
    process.exit(1);
  }
  info(`installer: kernel ${path.relative(DESKTOP_ROOT, kernel)}, installed bytes ${bytes}`);
  run(
    "cargo build installer shell",
    "node",
    [
      "scripts/run-cargo.mjs",
      "build",
      "--release",
      "--manifest-path",
      SHELL_MANIFEST,
      "--target-dir",
      SHELL_TARGET_DIR,
      "--features",
      SHELL_FEATURES,
    ],
    {
      env: {
        ...process.env,
        [ENV_KERNEL]: kernel,
        [ENV_INSTALLED_BYTES]: String(bytes),
        ...shellBrandEnv(brand),
      },
    },
  );
  const shell = path.join(nsisDir, names.setup);
  fs.copyFileSync(shellBuildOutput(DESKTOP_ROOT), shell);
  // 外壳只签这一次（EV 令牌多弹一次 PIN）；内嵌的内核已在 step 8 签过。
  if (signed) signOrExit(shell, "sign-shell");
  info(`installer: shell ${path.relative(DESKTOP_ROOT, shell)}`);
}

/**
 * 终端版 stabledge-tui 是纯客户端（0.4.6 瘦身）：从 tui/ 开 `client-bin` 单独编，不再是宿主 crate
 * 的第二个 bin。编好后签 cargo 产物，纯终端 zip `tui-dist --release --skip-build` 取的就是这份，
 * 和安装包同一次编译。Q-296（0.4.6）起图形版安装包不再带终端版：不再拷到 `binaries/` 作 externalBin。
 */
function buildTuiClient(signed) {
  if (process.platform !== "win32") return null;
  const targetDir = resolveTargetDir(DESKTOP_ROOT);
  run(
    "cargo build stabledge-tui (client-bin)",
    "node",
    ["scripts/run-cargo.mjs", ...clientBuildArgs(targetDir)],
    { cwd: DESKTOP_ROOT, env: clientBuildEnv(packageVersion()) },
  );
  const source = clientBinaryPath(targetDir, process.platform);
  if (signed) signOrExit(source, "sign-tui-client");
  info(`tui client (terminal zip only): ${source}`);
  return source;
}

/**
 * 图形包里的命令行小程序 `se`（Q-316/318；用户 12-16 定名）：tui crate 开 `cli-bin` 编，拷到
 * `src-tauri/binaries/se.exe`，在 bundler 之前签名；再把签好的文件复制成旧名别名 `stabledge.exe`（签名在文件里，
 * 复制后仍有效）。两份都经 resources 映射到 `<安装根>\bin\`（见 windowsResources）。正式版 NSIS 钩子用
 * `se.exe` 的 `__path add|remove` 改用户 PATH。
 */
function buildCliBin(signed) {
  if (process.platform !== "win32") return null;
  const targetDir = resolveTargetDir(DESKTOP_ROOT);
  run(
    "cargo build stabledge (cli-bin)",
    "node",
    ["scripts/run-cargo.mjs", ...cliBuildArgs(targetDir)],
    { cwd: DESKTOP_ROOT, env: clientBuildEnv(packageVersion()) },
  );
  const [primary, ...aliases] = CLI_STAGED.map(({ source }) =>
    path.join(DESKTOP_ROOT, "src-tauri", source),
  );
  fs.mkdirSync(path.dirname(primary), { recursive: true });
  fs.copyFileSync(cliBinaryPath(targetDir, process.platform), primary);
  if (signed) signOrExit(primary, "sign-cli-bin");
  for (const alias of aliases) fs.copyFileSync(primary, alias);
  const staged = [primary, ...aliases].map((file) => path.relative(DESKTOP_ROOT, file));
  info(`cli bin (installer bin\\): ${staged.join(", ")}`);
  return primary;
}

function signWfpHelper(helperPath, signed) {
  if (!signed || process.platform !== "win32" || !helperPath) return;
  signOrExit(helperPath, "sign-wfp-helper");
}

/** explorer / dllhost 加载它，智能应用控制会验签：和 wfp-helper 一样在 bundler 之前签。 */
function signThemeShell(dllPath, signed) {
  if (!signed || process.platform !== "win32" || !dllPath) return;
  signOrExit(dllPath, "sign-theme-shell");
}

/**
 * Windows 出包在 tauri.conf.json 的 resources 之外加主题扩展 DLL 和 .sdt 图标。把原表一并写进
 * 覆盖：覆盖层是否逐键合并 resources 取决于 tauri-cli 的合并方式，全量写出两种都对。
 */
function windowsResources() {
  const conf = JSON.parse(
    fs.readFileSync(path.join(DESKTOP_ROOT, "src-tauri", "tauri.conf.json"), "utf-8"),
  );
  const base = conf.bundle?.resources;
  if (Array.isArray(base)) {
    fail("tauri.conf.json 的 bundle.resources 应为映射表，没法追加主题扩展资源");
    process.exit(1);
  }
  return { ...(base ?? {}), ...themeShellResources(), ...cliResources() };
}

/** 签名失败即终止发版：不允许「以为签了其实没签」的产物继续往下走。 */
function signOrExit(file, label) {
  const status = signWindowsFile(file, { label });
  if (status !== 0) {
    fail(`${label} 失败（signtool 退出 ${status}）：${path.relative(DESKTOP_ROOT, file)}`);
    process.exit(1);
  }
}

// ============================================================================
// step 1：预检
// ============================================================================
function checkNode() {
  const major = Number.parseInt(process.versions.node.split(".")[0], 10);
  if (Number.isNaN(major) || major < 20) {
    fail(`Node.js ${process.versions.node} 不满足 >= 20.x；请升级到 Node 20 LTS+`);
    return;
  }
  info(`Node.js ${process.versions.node} ✓`);
}

function checkBin(label, names, install) {
  for (const n of names) {
    const r = spawnSync(n, ["--version"], { stdio: "ignore", shell: process.platform === "win32" });
    if (r.status === 0) {
      info(`${label} ✓ (${n})`);
      return;
    }
  }
  fail(`未找到 ${label}（已尝试 ${names.join(" / ")}）。${install}`);
}

function checkRust() {
  // 通过 scripts/run-cargo.mjs 间接调，复用其 PATH 兜底（含 ~/.cargo/bin）。
  const runCargo = path.join(__dirname, "run-cargo.mjs");
  const r = spawnSync("node", [runCargo, "--version"], {
    stdio: "ignore",
    shell: process.platform === "win32",
  });
  if (r.status !== 0) {
    fail("未找到 cargo。请通过 https://rustup.rs/ 安装 stable toolchain。");
    return;
  }
  info("cargo ✓ (via run-cargo.mjs)");
}

function checkPython() {
  const r = spawnSync("python", ["--version"], {
    encoding: "utf-8",
    shell: process.platform === "win32",
  });
  if (r.status !== 0) {
    fail("未找到 python。请安装 Python ≥ 3.11。");
    return;
  }
  const m = /Python (\d+)\.(\d+)/.exec(r.stdout || r.stderr || "");
  if (!m) {
    fail(`无法解析 python --version 输出：${r.stdout || r.stderr}`);
    return;
  }
  const [, maj, min] = m;
  if (Number(maj) < 3 || (Number(maj) === 3 && Number(min) < 11)) {
    fail(`Python ${maj}.${min} 不满足 >= 3.11。`);
    return;
  }
  info(`python ${maj}.${min} ✓`);
}

function preflight() {
  step(1, "preflight");
  if (process.platform === "linux") {
    fail("P9 当前不覆盖 Linux（决策已拍）。");
    return;
  }
  if (process.platform !== "win32" && process.platform !== "darwin") {
    fail(`不支持的平台 ${process.platform}（仅 win32 / darwin）。`);
    return;
  }
  checkNode();
  checkRust();
  checkPython();
  // tauri-cli 走 npx 调用（package.json devDependencies 已含 @tauri-apps/cli），
  // 不依赖全局安装；这里仅校验 npx 可用即可。
  checkBin(
    "npx",
    ["npx"],
    "请重装 Node 20 LTS+；npx 是 npm 自带工具，正常情况下跟随 Node 一起安装。",
  );
}

// ============================================================================
// 签名 ENV 策略（评审第二轮 finding High 1 收口：切 thumbprint 模式）
// ============================================================================
//
// **为什么不再支持 PFX `/p <password>`**：
//   `signtool sign /p <password> ...` 会把密码作为 signtool.exe 的进程命令行
//   参数。即便 release.mjs 把密码写成 `%X%` 占位符依赖 cmd shell 展开，最终
//   到 signtool 进程层仍然以明文形式落在 OS 进程列表（Windows 上其它登录用户
//   或运维监控可见），违反"密码永远不进入进程参数"的红线。
//
// **本切片采用的方案**：thumbprint 模式
//   1. 运维在 Windows runner 主机本地（**runner 主机预配置阶段，不进 GitLab
//      job script**）以管理员身份执行 PowerShell：
//        `$pwd = Read-Host -AsSecureString "Enter PFX password"`
//        `Import-PfxCertificate -FilePath <pfx> -CertStoreLocation `
//        `    Cert:\LocalMachine\My -Password $pwd`
//      把 PFX 导入到 Windows LocalMachine/My cert store；PFX 密码经
//      `-AsSecureString` 从 stdin 读取（**不进进程参数 / 不落 ps**），导入完
//      成后 .pfx 文件与密码记忆销毁，不再被任何后续步骤消费；
//   2. 运维记下证书的 SHA1 thumbprint（40 hex chars），通过 GitLab CI/CD
//      Variables 注入 `WINDOWS_SIGNING_CERT_THUMBPRINT`（公开值，Variable +
//      Protect，不需要 Mask）；
//   3. signtool 用 `/sm /sha1 <thumbprint>` 从 LocalMachine cert store 拿证
//      书签名，**签名过程不再涉及任何 secret**——thumbprint 只是证书指纹，
//      公开值。
//
// **禁止形态**（与 docs/release-signing.md §6 红线对齐）：
//   - `certutil -p <password> -importpfx <pfx>` —— 把 PFX 密码作为 args 落进
//     Windows 进程列表；
//   - 把上述任一形态写进 `.gitlab-ci.yml` / `.ps1` / repo 文件 / GitLab job
//     script —— 这是 runner 主机预配置阶段的人工操作，不进流水线脚本。
//
// 详细凭据获取与运维步骤见 docs/release-signing.md §2 / §4。
function resolveSigningMode() {
  // rejectLegacyPfxEnv() 已经在 main() 入口无条件跑过，本处不重复调用
  // （兜底守红线放在 main()，让 dry-run 路径也能拦住 PFX ENV 残留）。
  // 三态判断与 Windows 凭据判断在 windows-sign.mjs，sign-bundled-pe.mjs 用同一套。
  // 评审第六轮 finding Medium 收口：notarytool 切 keychain profile 模式后
  // mac 凭据集只剩 2 项——签名身份（CN，公开值，给 bundle.macOS.signingIdentity 用）
  // 与 keychain profile 名（公开值，给 notarize-macos.mjs `--keychain-profile`
  // 用）。`xcrun notarytool store-credentials` 一次性把 keyId / issuerId / .p8
  // 存进 keychain，submit 阶段不再把它们作为进程参数；详见 docs/release-signing.md
  // §3.4。
  const macCreds = Boolean(
    process.env.APPLE_DEVELOPER_ID_APPLICATION &&
    process.env.APPLE_DEVELOPER_ID_INSTALLER &&
    process.env.APPLE_NOTARYTOOL_PROFILE,
  );
  const credsPresent = process.platform === "win32" ? windowsCredsPresent() : macCreds;
  const mode = resolveSigningModeFor(process.env.STABLEDGE_RELEASE_SIGNED, credsPresent);
  if (mode.missingCreds) {
    fail("STABLEDGE_RELEASE_SIGNED=1 但凭据 ENV 不齐；请按 docs/release-signing.md 注入。");
    process.exit(1);
  }
  return { signed: mode.signed, credsPresent };
}

function resolveWindowsBundles() {
  const raw = (process.env.STABLEDGE_WINDOWS_BUNDLES || "").trim();
  // Windows 发布默认只产出 NSIS；MSI 仅在调用方明确指定时生成。
  if (!raw) return ["nsis"];
  const bundles = raw
    .split(/[,\s]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  const allowed = new Set(["nsis", "msi"]);
  const unknown = bundles.filter((item) => !allowed.has(item));
  if (bundles.length === 0 || unknown.length > 0) {
    fail(
      "STABLEDGE_WINDOWS_BUNDLES 只允许 nsis / msi（逗号分隔）。" +
        (unknown.length > 0 ? ` 未知值：${unknown.join(", ")}` : ""),
    );
    process.exit(1);
  }
  return [...new Set(bundles)];
}

function resolveUpdaterMode() {
  const required = process.env.STABLEDGE_UPDATER_REQUIRED;
  if (required !== undefined && required !== "0" && required !== "1") {
    fail("STABLEDGE_UPDATER_REQUIRED 只允许 0 / 1 / 未设置。");
    process.exit(1);
  }

  const values = {
    privateKey: process.env.TAURI_SIGNING_PRIVATE_KEY,
    password: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD,
    pubkey: process.env.STABLEDGE_UPDATER_PUBKEY,
    endpoint: process.env.STABLEDGE_UPDATER_ENDPOINT,
  };
  const core = [values.privateKey, values.pubkey, values.endpoint];
  const anyCore = core.some(Boolean);
  const allCore = core.every(Boolean);
  if (anyCore && !allCore) {
    fail(
      "updater ENV 处于半配置状态；TAURI_SIGNING_PRIVATE_KEY、" +
        "STABLEDGE_UPDATER_PUBKEY、STABLEDGE_UPDATER_ENDPOINT 必须同时提供。",
    );
    process.exit(1);
  }
  if (required === "1" && !allCore) {
    fail(
      "STABLEDGE_UPDATER_REQUIRED=1，但 updater 公钥、endpoint 或私钥未配置。" +
        "TAURI_SIGNING_PRIVATE_KEY_PASSWORD 仅在私钥本身已加密时需要。",
    );
    process.exit(1);
  }
  if (allCore && !values.endpoint.startsWith("https://")) {
    if (process.env.STABLEDGE_UPDATER_ALLOW_INSECURE !== "1") {
      fail(
        "updater endpoint 必须使用 HTTPS；本地联调需显式设置 STABLEDGE_UPDATER_ALLOW_INSECURE=1。",
      );
      process.exit(1);
    }
  }

  const enabled = required === "0" ? false : allCore;
  return { enabled, required: required === "1", ...values };
}

/**
 * 拒绝已废弃的 PFX 模式 ENV（`WINDOWS_SIGNING_CERT_PATH` /
 * `WINDOWS_SIGNING_CERT_PASSWORD`）残留触发误期望。运维如果还按旧文档配
 * PFX 路径，必须立刻 hard fail 而不是静默切到不签名 dry-run 让产物悄悄
 * 落红——同时给出迁移到 thumbprint 模式的明确指引。
 */
function rejectLegacyPfxEnv() {
  const legacy = ["WINDOWS_SIGNING_CERT_PATH", "WINDOWS_SIGNING_CERT_PASSWORD"].filter((k) =>
    Boolean(process.env[k]),
  );
  if (legacy.length === 0) return;
  fail(
    `检测到已废弃的 PFX 模式 ENV：${legacy.join(", ")}。本切片签名链路已切 ` +
      "thumbprint 模式（避免 PFX 密码进入进程参数）。请按 docs/release-signing.md §3.2 " +
      "用 `Import-PfxCertificate -FilePath <pfx> -CertStoreLocation Cert:\\LocalMachine\\My " +
      "-Password (Read-Host -AsSecureString)` 在 runner 主机本地一次性导入证书，并把对应的 " +
      "证书 SHA1 thumbprint 通过 WINDOWS_SIGNING_CERT_THUMBPRINT 注入 GitLab Variables。",
  );
  process.exit(1);
}

/**
 * 构造 `tauri build --config` 注入的 JSON 片段（仅在 signed=true 时被调用）。
 *
 * **安全契约**：
 * - signCommand 用 `signtool sign /sm /sha1 ...` thumbprint 模式，**完全不涉及
 *   PFX 密码**——证书已由运维提前 import 进 LocalMachine/My cert store；thumbprint
 *   是公开值（证书指纹），timestamp URL 是公开 RFC 3161 服务端点，二者都不是 secret。
 * - **使用 object notation `{ cmd, args }`**（评审第五轮 finding High 1 收口）：
 *   早期实现用 string notation `"signtool sign /sm /sha1 %X% ..."` 并依赖 Tauri
 *   bundler 经 `cmd /C` 让 Windows shell 展开 `%X%`；但 Tauri schema
 *   (`CustomSignCommandConfig::Command`) 实际是按空格 `split(' ')` 分词后直接
 *   `Command::new(cmd).args([...])` spawn，**不走 cmd shell**，`%X%` 字面量会
 *   原样传给 signtool，导致真签名当场报"找不到证书"。改成 object notation 后
 *   thumbprint / timestamp URL 由 release.mjs 直接读 ENV 真值塞进 args 数组，
 *   绕过 shell 展开依赖。
 * - 时间戳走 `/tr` (RFC 3161) + `/td sha256`：现代 Authenticode 标准，与 EV/OV
 *   CA 推荐的 timestamp endpoint 形态一致。
 * - `%1`：Tauri bundler 在每次回调时把待签文件路径替换 `%1`，必须保留这个占位符。
 * - `assertNoSecretLeak()` 作最后一道防线：扫描最终 JSON，发现任何已知 secret
 *   ENV 真值字面量出现就立刻 hard fail，杜绝"将来某轮改动不慎把密码 inline"。
 *   thumbprint / URL / Apple 证书 CN 都不在 SECRET_KEYS 列表里（公开值），inline
 *   合法。
 */
function buildTauriConfigOverride(signed, updater, windowsBundles) {
  const override = {};
  if (process.platform === "win32") {
    override.bundle = {
      externalBin: [
        "binaries/agent-sidecar",
        "binaries/channel-connector",
        "binaries/stabledge-wfp-helper",
      ],
      resources: windowsResources(),
    };
  }
  if (process.env.STABLEDGE_APP_IDENTIFIER) {
    override.identifier = process.env.STABLEDGE_APP_IDENTIFIER;
  }
  if (updater.enabled) {
    override.bundle = { ...(override.bundle ?? {}), createUpdaterArtifacts: true };
    override.plugins = {
      updater: {
        pubkey: updater.pubkey,
        endpoints: [updater.endpoint],
        ...(process.env.STABLEDGE_UPDATER_ALLOW_INSECURE === "1"
          ? { dangerousInsecureTransportProtocol: true }
          : {}),
      },
    };
  }
  if (windowsBundles && windowsBundles.length > 0) {
    override.bundle = {
      ...(override.bundle ?? {}),
      targets: windowsBundles,
    };
  }
  if (process.platform === "win32") {
    if (!signed) {
      assertNoSecretLeak(override);
      return Object.keys(override).length > 0 ? override : null;
    }
    // 真值 inline：thumbprint / URL 都是公开值；resolveSigningMode() 已经在
    // main() 早期保证 SIGNED=true 时这两项 ENV 必然非空。
    const thumbprint = process.env.WINDOWS_SIGNING_CERT_THUMBPRINT;
    const timestampUrl = process.env.WINDOWS_SIGNING_TIMESTAMP_URL;
    // 证书所在 cert store 由 `STABLEDGE_SIGNING_USER_STORE` 决定：
    //   - 未置位（默认 / CI）：加 `/sm`，signtool 查 LocalMachine/My，与
    //     docs/release-signing.md §3.2 的 `Import-PfxCertificate -CertStoreLocation
    //     Cert:\LocalMachine\My` 流程严格一致。
    //   - 置位（EV 硬件 token，如 GlobalSign SafeNet eToken）：去掉 `/sm`，
    //     signtool 默认查 CurrentUser/My——EV token 的私钥在硬件上、证书只注册到
    //     当前用户 store，无法导入 LocalMachine，`/sm` 会"找不到证书"。
    //     签名时 token 会弹 PIN（每个待签产物一次，需打包者在场输入）。
    const useUserStore = process.env.STABLEDGE_SIGNING_USER_STORE === "1";
    // `signtool.exe` 属 Windows SDK，不在默认 PATH（tauri 直接 spawn cmd 而非经
    // shell，找不到会报 `program not found`）。优先用 `WINDOWS_SIGNTOOL_PATH`
    // 绝对路径，回退裸 `signtool`（要求调用方已把 SDK bin 加入 PATH）。
    const signtoolCmd = process.env.WINDOWS_SIGNTOOL_PATH || "signtool";
    override.build = {
      beforeBundleCommand: {
        script: "node scripts/sign-main-before-bundle.mjs",
        cwd: DESKTOP_ROOT,
      },
    };
    override.bundle = {
      ...(override.bundle ?? {}),
      windows: {
        signCommand: {
          cmd: signtoolCmd,
          args: [
            "sign",
            ...(useUserStore ? [] : ["/sm"]),
            "/sha1",
            thumbprint,
            "/tr",
            timestampUrl,
            "/td",
            "sha256",
            "/fd",
            "sha256",
            "%1",
          ],
        },
      },
    };
    assertNoSecretLeak(override);
    return override;
  }
  if (signed) {
    override.bundle = {
      ...(override.bundle ?? {}),
      macOS: { signingIdentity: process.env.APPLE_DEVELOPER_ID_APPLICATION },
    };
  }
  assertNoSecretLeak(override);
  return Object.keys(override).length > 0 ? override : null;
}

/**
 * 最终 JSON 静态扫描：任何已知 secret ENV 的真值不应出现在 `--config` 注入串。
 *
 * 防御对象（"未来回归保险丝"）：
 * - `WINDOWS_SIGNING_CERT_PASSWORD`：thumbprint 模式后已不消费此 ENV，但若有
 *   人重新引入旧 PFX 模式并把密码拼进 signCommand args，立刻 hard fail；
 * - `APPLE_NOTARYTOOL_API_KEY_ID` / `APPLE_NOTARYTOOL_ISSUER_ID`：keychain
 *   profile 模式后这两项已从 release.mjs / notarize-macos.mjs 全部消费路径
 *   退出（凭据通过 `notarytool store-credentials` 一次性存进 keychain），但若
 *   未来切片绕过 profile 改回 args 注入，仍能拦下。注：长度阈值 8 让少量字符
 *   ENV 不会误命中（避免与 JSON 中无关数字字面冲突）。
 *
 * **当前合法 inline 字段**（不在 SECRET_KEYS 列表，不会触发拦截）：
 *   thumbprint / timestamp URL / Apple 证书 CN / keychain profile 名——四者
 *   都是公开值，args 中 inline 真值符合"signCommand 不依赖 shell 展开"前提。
 */
function assertNoSecretLeak(override) {
  const SECRET_KEYS = [
    "WINDOWS_SIGNING_CERT_PASSWORD",
    "APPLE_NOTARYTOOL_API_KEY_ID",
    "APPLE_NOTARYTOOL_ISSUER_ID",
    "TAURI_SIGNING_PRIVATE_KEY",
    "TAURI_SIGNING_PRIVATE_KEY_PASSWORD",
  ];
  const json = JSON.stringify(override);
  for (const k of SECRET_KEYS) {
    const v = process.env[k];
    if (v && v.length >= 8 && json.includes(v)) {
      fail(
        `signing config 注入串泄密：检测到 ENV ${k} 的真值出现在 --config JSON。` +
          " --config 注入串里只允许 inline 公开字段（thumbprint / timestamp URL /" +
          " 证书 CN / keychain profile 名）；secret 必须走 OS 凭据存储——Windows" +
          " 通过 `Import-PfxCertificate` 进 LocalMachine/My，macOS 通过" +
          " `xcrun notarytool store-credentials` 进 keychain。signtool / notarytool" +
          " 进程参数不应携带任何 secret 真值。",
      );
      process.exit(1);
    }
  }
}

// ============================================================================
// stale artifact 清理（评审 finding High 4 收口）
// ============================================================================
/**
 * 清理 `src-tauri/target/release/` 顶层 .exe 与上次的 bundle/ 产物。
 *
 * 为什么要清：
 *   - cargo 增量编译会复用 `target/release/`；上次构建的 `agent-desktop.exe` /
 *     `bundle/nsis/*.exe` 等可能保留下来。如果本次 tauri build 因任何原因
 *     未真正生成新的 main exe（例如 Cargo 选错 default binary、bundler 出错
 *     被吞），post smoke 仍然能在路径上 stat 到旧产物 → 误绿。
 *   - 清完后 `STABLEDGE_BUILD_START_MS` 时间戳作为基准；check-bundle --post
 *     校验产物 mtime ≥ buildStartMs，本次没生成的文件路径直接 ENOENT，强制
 *     hard fail。
 *
 * 不清的部分：
 *   - `target/release/build/`、`target/release/deps/`、`target/release/.fingerprint/`
 *     这些是 cargo 增量编译中间状态，清掉会导致下次 cargo build 全量重编（~10 min），
 *     CI 时间不可接受。本次需要的是产物级清理，不是 `cargo clean`。
 *   - `target/release/codegen_commands.exe` / `codegen_ipc_constants.exe`：
 *     `npm run check:codegen` 在前一步已经重建（dry-run 时也重建过），保留无害；
 *     但为防万一选 main binary 时仍被 bundler 误选，连带清掉。
 */
function cleanStaleReleaseArtifacts() {
  const releaseDir = resolveReleaseDir(DESKTOP_ROOT);
  if (!fs.existsSync(releaseDir)) {
    info("clean: target/release/ 不存在，跳过（首次构建）");
    return;
  }
  let removed = 0;
  for (const entry of fs.readdirSync(releaseDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (!entry.name.endsWith(".exe")) continue;
    const abs = path.join(releaseDir, entry.name);
    try {
      fs.unlinkSync(abs);
      removed += 1;
    } catch (e) {
      info(`clean: 删除 ${entry.name} 失败（${e.message}），跳过`);
    }
  }
  const bundleDir = path.join(releaseDir, "bundle");
  if (fs.existsSync(bundleDir)) {
    fs.rmSync(bundleDir, { recursive: true, force: true });
    removed += 1;
    info("clean: 删除 target/release/bundle/");
  }
  info(`clean: 移除 ${removed} 项 stale 产物`);
}

// ============================================================================
// 捆绑 CPython（macOS）：存在性校验 + Developer ID 预签名
// ============================================================================
const BUNDLED_PYTHON_DIR = path.join(DESKTOP_ROOT, "src-tauri", "resources", "python");
const MAC_ENTITLEMENTS = path.join(DESKTOP_ROOT, "src-tauri", "entitlements.plist");
const MACOS_GUARD_TESTS = [
  "src/components/Auth/LoginBackground.test.tsx",
  "src/platform/dialog.test.ts",
  "src/platform/macosInfoPlist.test.ts",
  "src/platform/macosRipgrep.test.ts",
  "src/platform/macosGitConfig.test.ts",
  "src/platform/systemPrivacy.test.ts",
  "src/features/system-privacy/SystemPrivacyPrompt.test.tsx",
  "plugin/com.stabledge.pc-control.macos/tests/macosPcControl.test.js",
  "plugin/com.stabledge.pc-control.macos/tests/worker.test.js",
];

/**
 * darwin：编译 macOS「电脑控制」插件的原生宿主 pc-host（14 版与 12 版两个变体，保护清单 §39，
 * 构建脚本一次处理两个产物），签名模式下用 Developer ID +
 * hardened runtime 预签名——与 CPython 同理必须在 tauri build 之前（.app 封印时原样拷入）。
 * tauri.macos.conf.json 的 beforeBuildCommand 也会调该脚本，但产物已新于源码会跳过，
 * 不会覆盖这里的签名。
 */
function buildMacosPcControlHost(identity) {
  const args = ["scripts/build-pc-control-macos.mjs", "--force"];
  if (identity) args.push("--sign", identity);
  const r = spawnSync("node", args, { cwd: DESKTOP_ROOT, stdio: "inherit" });
  if (r.status !== 0) {
    fail(`pc-control 宿主 pc-host 构建${identity ? " / 签名" : ""}失败（exit ${r.status}）`);
    process.exit(1);
  }
}

/**
 * darwin：构建「合盖继续工作」后台助手（保护清单 §47），签名模式下 Developer ID + hardened runtime 预签名。
 * 它经 bundle.macOS.files 拷进 Contents/MacOS，bundler 与 pkg-macos 都不会再签它，必须在 tauri build 之前签好。
 */
function buildMacosLidHelper(identity) {
  const args = ["scripts/build-lid-helper-macos.mjs", "--force"];
  if (identity) args.push("--sign", identity);
  const r = spawnSync("node", args, { cwd: DESKTOP_ROOT, stdio: "inherit" });
  if (r.status !== 0) {
    fail(`合盖后台助手构建${identity ? " / 签名" : ""}失败（exit ${r.status}）`);
    process.exit(1);
  }
}

/**
 * darwin: 确认 `resources/python/bin/python3` 已就位。
 *
 * 运行时由 `RuntimeVenvManager` 解析这个 base 解释器来建 venv 跑 python_execute。
 * 缺它则发版包在干净机器上 python_execute 会退化（resource_check.rs 仅 warn，
 * 不致命）——发版阶段必须 hard fail，避免"以为带了 python 其实没带"。
 * runtime 二进制走 .gitignore，每台构建机按 resources/python/README.md 本地 provision。
 */
function assertBundledMacosPython(target) {
  const basePy = path.join(BUNDLED_PYTHON_DIR, "bin", "python3");
  if (fs.existsSync(basePy)) {
    // 保护清单 §38：解释器架构必须与目标一致（Intel 包里带 arm python 装机后直接跑不起来）。
    const archError = checkBinaryArch(basePy, target);
    if (archError) {
      fail(
        `捆绑 CPython 架构与目标 ${target.arch} 不符：${path.relative(DESKTOP_ROOT, basePy)} ${archError}。` +
          ` 请把 ${target.rustTriple} 版 python-build-standalone provision 进 resources/python/。`,
      );
      process.exit(1);
    }
    info(`bundled CPython ✓ (${path.relative(DESKTOP_ROOT, basePy)}, ${target.swiftArch})`);
    return;
  }
  fail(
    `缺少捆绑 CPython：${path.relative(DESKTOP_ROOT, basePy)} 不存在。` +
      " 请按 src-tauri/resources/python/README.md 把 python-build-standalone 的" +
      " bin/include/lib/share 拷进 resources/python/（runtime 二进制不入 git，需本地 provision）。",
  );
  process.exit(1);
}

/**
 * 列出 `resources/python/` 下所有 Mach-O 文件（按 `file` 判定，不靠扩展名）。
 *
 * standalone CPython 把多数扩展静态链进了 libpython，lib-dynload 下只剩少量 .so；
 * 但 tcl/tk 等 dylib 仍在树里。只对 .so / .dylib / 有执行位的文件跑 `file`，
 * 避免对成千上万个 .py 逐个 spawn。
 */
function listMacosMachOFiles() {
  const script =
    `find "${BUNDLED_PYTHON_DIR}" -type f ` +
    `\\( -name '*.so' -o -name '*.dylib' -o -perm +111 \\) ` +
    `-exec sh -c 'file -b "$1" | grep -q "Mach-O" && echo "$1"' _ {} \\;`;
  const r = spawnSync("bash", ["-c", script], { encoding: "utf-8" });
  if (r.status !== 0) {
    fail(`列举捆绑 CPython Mach-O 失败：${r.stderr || r.stdout}`);
    process.exit(1);
  }
  return (r.stdout || "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 对捆绑 CPython 的每个 Mach-O 做 Developer ID + hardened runtime 签名。
 *
 * **为什么必须在 tauri build 之前**：`tauri build` 产出 `.app`，随后由
 * `pkg-macos.mjs` 封成 `.pkg`，公证（step 9）作用在 `.pkg` 上。若构建后再改
 * `.app` 内的 python，已生成的 `.pkg` 仍是旧的。因此预签名源
 * `resources/python/` 树——Tauri 封包时把已带 Developer ID 签名的二进制原样
 * 拷进 `.app` 并封 seal，`.pkg` 随之携带正确签名。
 *
 * standalone CPython 默认 **ad-hoc** 签名（TeamIdentifier=not set），公证会拒。
 * - 库（.dylib/.so）：`--options runtime`（hardened runtime 是公证硬要求）。
 * - 解释器可执行 `bin/python3.12`：额外带 `--entitlements`（disable-library-
 *   validation 等），它作为独立进程被 spawn，要能加载 pip 装的第三方 .so。
 * 解释器最后签，库先签。
 */
function signBundledMacosPython(identity) {
  if (!fs.existsSync(MAC_ENTITLEMENTS)) {
    fail(`缺少 entitlements：${path.relative(DESKTOP_ROOT, MAC_ENTITLEMENTS)}`);
    process.exit(1);
  }
  const machoFiles = listMacosMachOFiles();
  if (machoFiles.length === 0) {
    fail("捆绑 CPython 下未找到任何 Mach-O，疑似 provision 不完整。");
    process.exit(1);
  }
  // 库先签、解释器（bin/python3.12）最后签。
  const interp = machoFiles.filter((f) => path.basename(f) === "python3.12");
  const libs = machoFiles.filter((f) => path.basename(f) !== "python3.12");
  const ordered = [...libs, ...interp];
  info(`signing ${ordered.length} Mach-O under bundled CPython (libs first, interpreter last)`);
  for (const f of ordered) {
    const isInterp = path.basename(f) === "python3.12";
    const args = ["--force", "--options", "runtime", "--timestamp"];
    if (isInterp) args.push("--entitlements", MAC_ENTITLEMENTS);
    args.push("--sign", identity, f);
    const r = spawnSync("codesign", args, { stdio: "inherit" });
    if (r.status !== 0) {
      fail(`codesign 失败：${path.relative(DESKTOP_ROOT, f)}（exit ${r.status}）`);
      process.exit(1);
    }
  }
  // 抽验解释器签名确实落到 Developer ID（非 adhoc），避免静默回归。
  const verify = spawnSync(
    "codesign",
    ["-dvv", path.join(BUNDLED_PYTHON_DIR, "bin", "python3.12")],
    { encoding: "utf-8" },
  );
  const out = `${verify.stdout || ""}${verify.stderr || ""}`;
  if (/Signature=adhoc/.test(out) || !/Authority=Developer ID Application/.test(out)) {
    fail(`捆绑 CPython 解释器签名校验未通过（仍是 adhoc 或非 Developer ID）：\n${out}`);
    process.exit(1);
  }
  info("bundled CPython 解释器签名校验 ✓ (Developer ID + runtime)");
}

/**
 * darwin 跳过 `python build.py` 时（交叉编译必须跳过）：确认目标 triple 的 sidecar / connector
 * 已预先放进 `src-tauri/binaries/`（tauri.conf.json externalBin 按 `<name>-<triple>` 取），
 * 且 `lipo -archs` 含目标架构。PyInstaller 不支持交叉打包，本机 build.py 只会产出本机架构。
 */
function assertPrebuiltMacosSidecars(target) {
  let bad = false;
  for (const name of ["agent-sidecar", "channel-connector"]) {
    const rel = path.join("src-tauri", "binaries", `${name}-${target.rustTriple}`);
    const abs = path.join(DESKTOP_ROOT, rel);
    if (!fs.existsSync(abs)) {
      fail(`预构建 sidecar 缺失：${rel}。`);
      bad = true;
      continue;
    }
    const archError = checkBinaryArch(abs, target);
    if (archError) {
      fail(`预构建 sidecar 架构不符：${rel} ${archError}。`);
      bad = true;
      continue;
    }
    info(`prebuilt ${name} ✓ (${rel}, ${target.swiftArch})`);
  }
  if (bad) {
    fail(
      target.arch === "x86_64"
        ? "Intel sidecar 需在 Intel 机器上构建后放入：在 Intel Mac 上跑 `cd python && python build.py`，" +
            "把 src-tauri/binaries/agent-sidecar-x86_64-apple-darwin 与 channel-connector-x86_64-apple-darwin " +
            "拷到本机同名路径（并移走其它 triple 的副本，check-bundle --pre 会把它们当过期产物）。"
        : `${target.rustTriple} sidecar 需在同架构机器上跑 python build.py 后放入 src-tauri/binaries/。`,
    );
    process.exit(1);
  }
}

/** 随包 Node 可执行文件（交叉编译时 step 5/6 临时换成本机 Node，见 §53）。 */
const BUNDLED_NODE_BIN = path.join(DESKTOP_ROOT, "src-tauri", "resources", "node", "bin", "node");
const BUNDLED_NODE_ASIDE = `${BUNDLED_NODE_BIN}.cross-target-aside`;

/** 上次交叉编译被强杀时留下的目标架构 Node 放回原位（此时原位是本机 Node 的副本）。 */
function restoreBundledNodeIfLeftAside() {
  if (!fs.existsSync(BUNDLED_NODE_ASIDE)) return false;
  fs.rmSync(BUNDLED_NODE_BIN, { force: true });
  fs.renameSync(BUNDLED_NODE_ASIDE, BUNDLED_NODE_BIN);
  return true;
}

/**
 * 保护清单 §53：mac 交叉编译时 step 5/6 的本机 cargo 构建 / 测试需要两样本机能用的东西：
 *   1. 本机 triple 的 sidecar 文件（tauri build script 按本机 triple 检查 externalBin）：放空占位，已存在的不动；
 *   2. 能在本机执行的随包 Node（`global_worker` 等测试用 `resources/node` 起真实 Worker，x86_64 Node 在没装
 *      Rosetta 的 Apple 芯片上报 Bad CPU type）：把目标架构 Node 挪开，临时放本机 Node（process.execPath）的副本。
 * 必须在 check-bundle --pre 之后（它按目标架构校验这两处），step 7 前调用返回的清理函数还原；进程退出时也会还原。
 * 非交叉编译（含 Windows 的 null）什么都不做。
 */
function createCrossHostShims(target) {
  if (hostSidecarPlaceholderNames(target).length === 0) return () => {};
  if (restoreBundledNodeIfLeftAside()) info("cross build: 还原了上次遗留的目标架构 Node");
  const created = [];
  for (const name of hostSidecarPlaceholderNames(target)) {
    const abs = path.join(DESKTOP_ROOT, "src-tauri", "binaries", name);
    if (fs.existsSync(abs)) continue;
    fs.writeFileSync(abs, "", { mode: 0o755 });
    created.push(abs);
  }
  let nodeSwapped = false;
  if (fs.existsSync(BUNDLED_NODE_BIN)) {
    fs.renameSync(BUNDLED_NODE_BIN, BUNDLED_NODE_ASIDE);
    fs.copyFileSync(process.execPath, BUNDLED_NODE_BIN);
    fs.chmodSync(BUNDLED_NODE_BIN, 0o755);
    nodeSwapped = true;
  }
  const cleanup = () => {
    for (const abs of created.splice(0)) fs.rmSync(abs, { force: true });
    if (nodeSwapped) {
      nodeSwapped = false;
      restoreBundledNodeIfLeftAside();
    }
  };
  process.on("exit", cleanup);
  info(
    `cross build: host shims for step 5/6 · sidecar placeholders [${created.map((p) => path.basename(p)).join(", ")}]` +
      (nodeSwapped ? ` · resources/node/bin/node → host node ${process.version}` : ""),
  );
  return cleanup;
}

// ============================================================================
// 主流程
// ============================================================================
function main() {
  // 保护清单 §50：Xcode 27 链接器弄坏 proc-macro dylib，darwin 给 RUSTFLAGS 加 -no_fixup_chains（其它平台不动）。
  const linkerFix = applyMacosLinkerWorkaround(process.env);
  if (linkerFix) info(`macOS linker workaround: ${linkerFix}=${process.env[linkerFix]}`);
  // 保护清单 §38：macOS 目标架构（STABLEDGE_MACOS_TARGET，不设 = 本机）。Windows 为 null，下面所有
  // macosTarget 分支都不进。
  const macosTarget = process.platform === "darwin" ? resolveMacosTargetOrExit("release") : null;
  // 保护清单 §53：交叉编译时 RUSTFLAGS 不到本机 proc-macro，改用本机 triple 的 linker 包装补 -no_fixup_chains。
  const hostLinker = applyMacosCrossHostLinker(process.env, macosTarget, __dirname);
  if (hostLinker) info(`macOS cross host linker: ${hostLinker}=${process.env[hostLinker]}`);
  info(
    `platform=${process.platform} arch=${process.arch}` +
      (macosTarget ? ` macosTarget=${describeMacosTarget(macosTarget)}` : "") +
      ` dryRun=${DRY_RUN}`,
  );
  // STABLEDGE_SKIP_PY_BUILD=1 只在 darwin 生效：跳过 step 3 的 python build.py，改为校验预放的 sidecar。
  const skipPyBuild = macosTarget !== null && process.env.STABLEDGE_SKIP_PY_BUILD === "1";
  if (macosTarget?.cross && !skipPyBuild && !DRY_RUN) {
    fail(
      `${MACOS_TARGET_ENV}=${macosTarget.arch} 是交叉编译（本机 ${macosTarget.hostArch}）：本机 python build.py ` +
        "只会产出本机架构的 sidecar。请设 STABLEDGE_SKIP_PY_BUILD=1，并把目标架构机器上构建的 " +
        `src-tauri/binaries/agent-sidecar-${macosTarget.rustTriple} / channel-connector-${macosTarget.rustTriple} 预先放好。`,
    );
    process.exit(1);
  }
  // 评审收口（review2-finding-high1）：废弃 ENV 兜底守红线，dry-run 路径
  // 也拦得住——避免 ops 残留 `WINDOWS_SIGNING_CERT_PATH` /
  // `WINDOWS_SIGNING_CERT_PASSWORD` 时静默走旧 PFX 思路而无人发觉。
  rejectLegacyPfxEnv();
  // 0.4.5 任务十九：正式打包必须显式声明构建渠道（release / internal），未设或非法值直接失败。
  // 渠道经环境变量透传给 step 6 的 check:release 与 tauri build 的 beforeBuildCommand；
  // release 渠道下服务器表只允许正式服务器，忘设变量不能让强校验被跳过（fail-closed）。
  let channel;
  try {
    channel = resolvePackagingChannel(process.env, { dryRun: DRY_RUN });
  } catch (e) {
    if (!(e instanceof BuildChannelError)) throw e;
    fail(e.message);
    process.exit(1);
  }
  info(`build channel: ${channel}`);
  preflight();
  if (hadFailure) process.exit(1);

  // 评审收口（review3-finding-medium1）：签名模式判断 + 凭据存在性校验
  // 必须 fail-fast。早跑能让 `STABLEDGE_RELEASE_SIGNED=1` 但凭据缺失的场景
  // 在还没花几分钟跑 frontend build / 清掉 target/release/bundle/ 之前就 hard
  // fail，避免：
  //   (a) 浪费 CI 分钟与 runner cache；
  //   (b) 把上次产物清掉后 fail，让本机用户处于"想重跑没产物可参考"的
  //       不一致状态；
  //   (c) 让 `/sm` 缺失 / signCommand 字面量泄密这类配置错误推迟到最后才暴露。
  // 在 dry-run 路径上也跑一次，让"签名 ENV 缺一项"在 CI dry smoke 阶段就被
  // 发现，而不是等真签名 pipeline 触发才意识到。
  const { signed, credsPresent } = resolveSigningMode();
  info(`signing: signed=${signed} credsPresent=${credsPresent}`);
  // 品牌生成物先写好（前端与 tauri build 都读）；品牌关掉更新器时覆盖 updater，见 docs/品牌配置.md。
  const { releaseBrand, updater } = releaseBrandOrExit(resolveUpdaterMode, fail);
  if (updater.enabled && !signed) {
    fail("官方 updater 构建必须同时启用 OS 代码签名（STABLEDGE_RELEASE_SIGNED=1）。");
    process.exit(1);
  }
  info(`updater: enabled=${updater.enabled} required=${updater.required}`);
  const windowsBundles = process.platform === "win32" ? resolveWindowsBundles() : null;
  if (windowsBundles) {
    info(`windows bundles: ${windowsBundles.join(",")}`);
  }
  const buildEnv = {
    ...process.env,
    VITE_STABLEDGE_UPDATER_ENABLED: updater.enabled ? "1" : "0",
    // Tauri CLI 未收到该变量时会进入交互式口令读取，即使私钥本身未加密也会
    // 让非交互发布任务永久等待。通过 spawn 的 env 对象显式传空字符串可表示
    // “无口令私钥”；加密私钥仍透传调用方提供的真实口令。
    ...(updater.enabled ? { TAURI_SIGNING_PRIVATE_KEY_PASSWORD: updater.password ?? "" } : {}),
    ...(windowsBundles ? { STABLEDGE_WINDOWS_BUNDLES: windowsBundles.join(",") } : {}),
  };

  step(2, "check:version (复用 check-structure.ts checkVersionConsistency)");
  run("check:version", "npx", ["tsx", "scripts/check-structure.ts", "--only=version"]);
  // 用户 11-12 定：打包前必须过 i18n 门禁；放在构建 sidecar 之前，失败时不白耗构建时间。
  const i18nFailure = runReleaseI18nGates((script) => runStatus(script, "npm", ["run", script]));
  if (i18nFailure) {
    fail(i18nFailure.message);
    process.exit(1);
  }

  if (DRY_RUN) {
    step(3, "[dry-run] skip python build.py");
    step(4, "[dry-run] skip check-bundle --pre");
  } else {
    if (skipPyBuild) {
      step(3, `[skip] python build.py (STABLEDGE_SKIP_PY_BUILD=1) · verify prebuilt sidecar`);
      assertPrebuiltMacosSidecars(macosTarget);
    } else {
      step(3, "python build.py (sidecar)");
      run("python build.py", "python", ["build.py"], { cwd: PYTHON_DIR });
    }
    const helperPath = buildWfpHelper();
    signWfpHelper(helperPath, signed);
    signThemeShell(buildThemeShell(), signed);
    // office-worker 与 skill-runtime（tsx/esbuild）的 node_modules 不入 git 却随包原样分发；
    // 每次发版按各自 lockfile 重装，不依赖构建机上碰巧残留的依赖，用户装机后无需自己安装任何东西。
    run("office-worker:install", "npm", ["run", "office-worker:install"]);
    run("skill-runtime:install", "npm", ["run", "skill-runtime:install"]);
    // mac 分支（保护清单 §65）：交叉编 Intel 时 npm ci 装的是本机架构的 esbuild，换成目标架构。
    if (macosTarget?.cross) {
      run("skill-runtime-macos-cross", "node", ["scripts/skill-runtime-macos-cross.mjs"]);
    }
    // 内置技能的 Python 依赖同理随包分发：用户机器上现装的扩展模块没签名，开着 SAC 时加载会被拦。
    run("python-skill-deps:install", "npm", ["run", "python-skill-deps:install"]);
    step(4, "check-bundle --pre");
    run("check-bundle", "node", ["scripts/check-bundle.mjs", "--pre", process.platform]);
  }

  // 保护清单 §53：必须在 check-bundle --pre 之后放（它把非目标 triple 的 sidecar 当过期产物），step 7 前删。
  const removeHostPlaceholders = createCrossHostShims(macosTarget);

  step(5, "check:codegen");
  run("check:codegen", "npm", ["run", "check:codegen"]);

  step(6, "check:release + storage upgrade/scope gates");
  run("check:release", "npm", ["run", "check:release"]);
  run("check:upgrade-fixtures", "npm", ["run", "check:upgrade-fixtures"]);
  run("check:scope-tokens", "npm", ["run", "check:scope-tokens", "--", "--release"]);
  run("test:e2e:upgrade", "npm", ["run", "test:e2e:upgrade"]);
  run("test:rust", "npm", ["run", "test:rust"]);
  // tui/ 自带空 [workspace]，宿主 crate 的 cargo test 跑不到它：单独补 test / clippy / fmt。
  run("test:tui", "npm", ["run", "test:tui"]);
  run("lint:tui", "npm", ["run", "lint:tui"]);
  run("fmt:tui:check", "npm", ["run", "fmt:tui:check"]);
  if (process.platform === "darwin") {
    // 合并 domode 易被覆盖的 macOS 专属行为，见 docs/MacOS-only/macos-merge-protection-checklist.md。
    run("test:macos-guards", "npx", ["vitest", "run", ...MACOS_GUARD_TESTS]);
    run("test:pc-host", "node", ["scripts/build-pc-control-macos.mjs", "--test"]);
  }

  removeHostPlaceholders();

  if (DRY_RUN) {
    info("[dry-run] 跳过 step 7-10（npm run build / tauri build / sign / check-bundle --post）。");
    info("[release] dry-run OK");
    return;
  }

  step(7, "npm run build (frontend)");
  run("npm run build", "npm", ["run", "build"], { env: buildEnv });

  // 评审收口（finding High 4）：清理 `target/release/` 顶层 .exe 与 bundle/
  // 上次产物，让本次 tauri build 的产物时间戳必然 > 本时刻，便于 post smoke
  // 用 mtime 做"本次构建 vs stale artifact"的判别。codegen_commands.exe /
  // codegen_ipc_constants.exe 由 `npm run check:codegen` 重新构建，清理后
  // 在 dry-run 不重建也不影响（CI release job 在 release:dry 里已经构建过）。
  const buildStartMs = Date.now();
  cleanStaleReleaseArtifacts();
  // 终端版客户端在清理之后编并签，只给纯终端 zip 用（见 buildTuiClient）。
  buildTuiClient(signed);
  // 命令行小程序进图形安装包的 bin\（Q-316/318）。
  buildCliBin(signed);

  // macOS：捆绑 CPython 必须就位，且（签名模式下）在 tauri 封包前用 Developer ID
  // 预签名其全部 Mach-O——见 signBundledMacosPython() 注释里的"为何在 build 之前"。
  if (process.platform === "darwin") {
    assertBundledMacosPython(macosTarget);
    if (signed) {
      signBundledMacosPython(process.env.APPLE_DEVELOPER_ID_APPLICATION);
    } else {
      info("[skip] 捆绑 CPython 预签名（dry-run / unsigned）");
    }
    buildMacosPcControlHost(signed ? process.env.APPLE_DEVELOPER_ID_APPLICATION : null);
    buildMacosLidHelper(signed ? process.env.APPLE_DEVELOPER_ID_APPLICATION : null);
  }

  step(8, `tauri build${signed ? " (signed)" : " (unsigned, --no-sign)"}`);
  const tauriArgs = ["run", "tauri", "build"];
  const override = buildTauriConfigOverride(signed, updater, windowsBundles);
  let signConfigPath = null;
  // `--` 之后的参数透传给 tauri build。signed / unsigned 互斥：
  //   - signed：注入 signCommand 的 --config（见下）；
  //   - unsigned：传官方 --no-sign，让 bundler 跳过 signtool / codesign，
  //     无视 tauri.conf.json 写死的 bundle.windows.certificateThumbprint
  //     （内网 / 无证书机器也能正常出未签名安装包）。
  // 发布脚本始终是非交互任务；任何缺失凭据都应直接失败，不能等待 stdin。
  // 显式带上 gui：agent-desktop 声明了 required-features = ["gui"]，tauri-cli 只看命令行
  // --features 判断（不认 default），不带就跳过它。同理这里不带 terminal-host：纯终端宿主
  // stabledge-host 声明了 required-features = ["terminal-host"]，因此不编也不进安装包（Q-296）。
  // 终端版 stabledge-tui 不在宿主 crate 里，也不进安装包。
  const passthrough = ["--ci", "--features", "gui"];
  // 保护清单 §38：只有显式设置 STABLEDGE_MACOS_TARGET 才传 --target（即使与本机相同），产物随之
  // 落到 <target>/<triple>/release，与 target-dir.mjs::resolveReleaseDir 同口径；未设时与原来一致。
  if (macosTarget?.explicit) {
    passthrough.push("--target", macosTarget.rustTriple);
  }
  if (windowsBundles && windowsBundles.length > 0) {
    passthrough.push("--bundles", ...windowsBundles);
  }
  // 品牌叠加配置排在 release 自己的 --config 之前；默认品牌为空，不加参数。
  passthrough.push(...releaseBrand.configArgs);
  if (override) {
    // Windows 上 release.mjs::run() 用 `shell: true` 经 cmd 调 npm，内联
    // `--config '<json>'` 里 JSON 的双引号会被 cmd 吞掉（键变成无引号 →
    // tauri "key must be a string" 解析失败）。改写到临时 JSON 文件、`--config`
    // 传**文件路径**（Tauri 同时支持 JSON 串与文件路径两种形态），绕开 shell
    // 引号问题。文件内只含公开字段（thumbprint / 时间戳 URL / 证书 CN），
    // assertNoSecretLeak() 已校验无 secret。
    signConfigPath = path.join(DESKTOP_ROOT, "src-tauri", ".tauri-release-config.json");
    fs.writeFileSync(signConfigPath, JSON.stringify(override), "utf-8");
    passthrough.push("--config", signConfigPath);
  }
  if (!signed) {
    passthrough.push("--no-sign");
  }
  if (passthrough.length > 0) {
    tauriArgs.push("--", ...passthrough);
  }
  if (signed && process.platform === "win32") {
    // 智能应用控制对每个被加载的 PE 验签：随包资源里没签名的在 bundler 之前补签（各步往
    // resources 预装都已完成）；onefile 的内层由 build.py 签 build venv。
    run("sign-bundled-pe", "node", [
      "scripts/sign-bundled-pe.mjs",
      ...bundleSignDirs(DESKTOP_ROOT),
    ]);
    // signCommand 由 bundler 直接调 signtool，没法逐次提示，只能在进入前说清楚。
    info(
      ">>> 本步会多次调用 signtool（主程序、sidecar、卸载程序、NSIS 内核），" +
        "使用硬件令牌时每次都可能弹出 PIN 框；step 8b 还要再签一次安装器外壳。",
    );
  }
  try {
    run("tauri build", "npm", tauriArgs, { env: buildEnv });
  } finally {
    // 公开值文件，构建成功后即删。失败路径下 run() 走 process.exit 不触发本
    // finally，残留文件仅含公开字段（无 secret）、且被 .gitignore 排除、下次运行
    // 覆盖，无害。
    if (signConfigPath) {
      try {
        fs.rmSync(signConfigPath, { force: true });
      } catch {
        /* 残留无害（仅公开字段），下次运行覆盖 */
      }
    }
  }

  // 外壳版本已在 step 2 的 check:version 里与 package.json 核对过。
  if (windowsBundles?.includes("nsis")) {
    step("8b", `installer shell${signed ? " (signed)" : " (unsigned)"}`);
    buildInstallerShell(signed, releaseBrand.brand);
  }

  // macOS 分发产物为 PKG（替代 DMG）：Tauri 只产 `.app`（见 tauri.macos.conf.json
  // targets=["app"]），这里用 pkg-macos.mjs 封成 `.pkg`。signed 时用 Developer ID
  // Installer 证书签；dry-run / unsigned 时产无签名 pkg 仅验流程。
  if (process.platform === "darwin") {
    step("8.5", `pkg-macos${signed ? " (signed)" : " (unsigned)"}`);
    const version = JSON.parse(
      fs.readFileSync(path.join(DESKTOP_ROOT, "package.json"), "utf-8"),
    ).version;
    // 文件名架构沿用旧命名（aarch64 / x64），按目标而非本机取（交叉编译 Intel 时是 x64）。
    const arch = macosTarget.pkgArch;
    const releaseDir = resolveReleaseDir(DESKTOP_ROOT);
    const appPath = path.join(releaseDir, "bundle", "macos", "StablEdge.app");
    const pkgPath = path.join(releaseDir, "bundle", "pkg", `StablEdge_${version}_${arch}.pkg`);
    run("pkg-macos", "node", ["scripts/pkg-macos.mjs", appPath, pkgPath]);

    if (signed) {
      step(9, "notarize + staple (macOS only, signed)");
      run("notarize-macos", "node", ["scripts/notarize-macos.mjs", pkgPath]);
    } else {
      step(9, "[skip] notarize (dry-run / unsigned)");
    }

    // 保护清单 §46（pkg打包.md §9.9）：tauri build 里打的 updater 包是 pkg-macos 修软链、re-seal
    // 之前的快照——npm / npx 是解引用副本，自动更新后的用户跑不起来。用修好的 .app 重做并重签。
    if (updater.enabled) {
      step("9.5", "macOS updater archive from fixed .app (re-tar + re-sign)");
      run("macos-updater-archive", "node", ["scripts/macos-updater-archive.mjs", appPath], {
        env: buildEnv,
      });
    }
  } else {
    step(9, "[skip] notarize (Windows)");
  }

  step(10, "check-bundle --post");
  // 签名状态通过 STABLEDGE_RELEASE_SIGNED 透传给 check-bundle 决定是否调
  // signtool verify / codesign --verify。STABLEDGE_BUILD_START_MS 透传本次
  // build 起始时间，让 check-bundle --post 验证 installer / agent-desktop.exe
  // 的 mtime ≥ buildStartMs（防止取到上次构建残留的 stale artifact 误绿）。
  const baseEnv = {
    ...buildEnv,
    STABLEDGE_BUILD_START_MS: String(buildStartMs),
    STABLEDGE_UPDATER_REQUIRED: updater.enabled ? "1" : "0",
  };
  const env = signed ? { ...baseEnv, STABLEDGE_RELEASE_SIGNED: "1" } : baseEnv;
  run("check-bundle", "node", ["scripts/check-bundle.mjs", "--post", process.platform], { env });

  info("[release] OK");
}

main();
