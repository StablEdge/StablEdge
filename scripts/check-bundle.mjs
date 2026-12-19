#!/usr/bin/env node
/**
 * P9-3：bundle 产物两段校验。
 *
 * 子命令：
 *   --pre  <platform>  在 `tauri build` 之前调，看源产物
 *                       （src-tauri/binaries 下的 sidecar 文件）。
 *   --post <platform>  在 `tauri build` 之后调，看 bundle 产物
 *                       （Windows: NSIS / MSI；macOS: PKG + .app；+ 体积基线 + 可选签名 verify）。
 *
 * 设计动机（plan §P9-3 评审收口 finding 2）：
 *   `target/release/binaries/` 不是 Tauri 稳定契约——sidecar 是否在该目录有
 *   镜像副本依平台 / bundler 版本而异，不能依赖。改成两段断言：
 *     pre  阶段证 sidecar 源产物存在 + 字节头合理 + size 基线；
 *     post 阶段证 installer / .app 物理体积达标 + .app 内实际路径含 sidecar。
 *   sidecar 缺失 → pre 直接红，installer 漏 sidecar → post 体积锁兜底。
 *
 * 体积基线常量集中在文件顶部：
 *   - 修改任一基线必须经过 PR review 与本文件 git diff 双锁；
 *   - 与 docs/loc-baseline.json 同思路，让"产物体积异常"显式可见、不被静默放过。
 *
 * 签名 verify 段只在 `STABLEDGE_RELEASE_SIGNED=1` 时执行（dry-run 模式跳过），
 * 凭据未注入的 P9-4 当前形态不会因签名缺失误报红（plan §P9-4）。
 */

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { checkMacosPythonCompat } from "./check-macos-python-compat.mjs";
import { RIPGREP_LICENSE_FILES } from "./check-release-resources.mjs";
import {
  checkSkillRuntimeInstalled,
  checkSkillRuntimeSource,
} from "./check-bundle-skill-runtime.mjs";
import {
  checkPythonOfficeLibs,
  describePythonOfficeFailure,
  PYTHON_OFFICE_LIBS,
} from "./check-python-office-libs.mjs";
import { checkBinaryArch, describeMacosTarget, resolveMacosTargetOrExit } from "./macos-target.mjs";
import { verifyUpdaterArchive } from "./macos-updater-archive.mjs";
import { checkPcHostBinary, PC_CONTROL_MACOS_VARIANTS } from "./pc-control-macos-variants.mjs";
import { checkCliInInstaller, checkNoTerminalInInstaller } from "./check-bundle-tui.mjs";
import {
  parseInstalledFiles,
  renderedNsiPath,
  SIG_EXT,
  sha256Hex,
  shellKernelIssues,
  verifyUpdaterSignature,
  windowsArtifactNames,
} from "./installer-shell-release.mjs";
import { checkBundlePe } from "./check-bundle-pe.mjs";
import {
  checkThemeShellPre,
  consistencyIssues,
  installedIssues as themeShellInstalledIssues,
  readSources as readThemeShellSources,
  THEME_SHELL_BINARY,
  THEME_SHELL_DLL,
} from "./check-bundle-theme-shell.mjs";
import { resolveReleaseDir } from "./target-dir.mjs";
import { verifyWindowsFile } from "./windows-sign.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(__dirname, "..");

// ============================================================================
// 体积基线常量（修改需要 PR review）
// ============================================================================
/** PyInstaller --onefile 单 sidecar 下界（≥ 10 MB；空文件 / 漏依赖会立即破线）。 */
const SIDECAR_MIN_BYTES = 10 * 1024 * 1024;
/**
 * 完整 NSIS / MSI / PKG 安装包下界（≥ 30 MB）。
 *
 * 经验值：当前 sidecar 23 MB（PyInstaller 单文件）+ 主 exe 26 MB + 前端 dist
 * 经 NSIS LZMA solid 压缩后 ≈ 40 MB；漏 sidecar 时 installer 会跌到 18-22 MB
 * 量级，30 MB 基线能稳定区分。MSI 压缩比与 NSIS 接近；macOS PKG（xar 压缩，
 * 含 .app + 捆绑 CPython）体量同量级，沿用同基线。
 *
 * 不再使用"installer >= 主 exe + sidecar 必占份额"的相加下界——installer
 * 是压缩产物，原物加和与压缩后体积没有线性关系，强行锁会把合规包误报红。
 * sidecar 漏装的兜底由 (a) `--pre` 锁源产物存在 + 字节头合理 + 10 MB 体积
 * 与 (b) installer 30 MB 下界两层共同承担。
 */
const INSTALLER_MIN_BYTES = 30 * 1024 * 1024;
/** Tauri release 主二进制下界（≥ 1 MB；空 stub / 编译失败会立即破线）。 */
const APP_EXE_MIN_BYTES = 1 * 1024 * 1024;
const WFP_HELPER_MIN_BYTES = 64 * 1024;
// ============================================================================
// 字节头魔数（pre 阶段防止空文件 / wrong-format 静默通过）
// ============================================================================
const PE_MAGIC = Buffer.from([0x4d, 0x5a]); // "MZ" — Windows PE/EXE
const MACHO_MAGICS = [
  Buffer.from([0xfe, 0xed, 0xfa, 0xce]), // mach-o 32-bit BE
  Buffer.from([0xce, 0xfa, 0xed, 0xfe]), // mach-o 32-bit LE
  Buffer.from([0xfe, 0xed, 0xfa, 0xcf]), // mach-o 64-bit BE
  Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), // mach-o 64-bit LE
  Buffer.from([0xca, 0xfe, 0xba, 0xbe]), // mach-o universal (fat) BE
  Buffer.from([0xbe, 0xba, 0xfe, 0xca]), // mach-o universal (fat) LE
];

let hadFailure = false;
function fail(msg) {
  hadFailure = true;
  console.error(`[check:bundle] FAIL: ${msg}`);
}
function info(msg) {
  console.log(`[check:bundle] ${msg}`);
}

/**
 * 保护清单 §38：macOS 目标架构（`STABLEDGE_MACOS_TARGET`，不设 = 本机）。Windows 为 null。
 * `MACOS_CROSS`（目标 ≠ 本机）时不执行任何目标架构二进制，改用 `lipo -archs` 校验架构；其余校验照常。
 */
const MACOS_TARGET =
  process.platform === "darwin" ? resolveMacosTargetOrExit("check:bundle") : null;
const MACOS_CROSS = MACOS_TARGET?.cross === true;

/**
 * 本次打包的目标 triple，与 python/build.py / externalBin 的 sidecar 后缀对齐：
 *   Windows  → x86_64-pc-windows-msvc
 *   macOS    → 目标架构（不设 STABLEDGE_MACOS_TARGET 时就是本机）：aarch64-apple-darwin / x86_64-apple-darwin
 * 不调 `rustc -vV`，避免对 Rust toolchain 的硬依赖（pre/post 都跑得起）。
 */
function getHostTriple() {
  if (process.platform === "win32") return "x86_64-pc-windows-msvc";
  if (process.platform === "darwin") return MACOS_TARGET.rustTriple;
  return null;
}

/** 交叉编译时代替执行的架构校验：含目标架构切片即通过。 */
function checkMacosArch(label, abs) {
  const problem = checkBinaryArch(abs, MACOS_TARGET);
  if (problem) {
    fail(`${label} 架构不符（${path.relative(DESKTOP_ROOT, abs)}）：${problem}`);
    return false;
  }
  info(`arch · ${label} 含 ${MACOS_TARGET.swiftArch} OK（交叉编译，不执行）`);
  return true;
}

function readPackageVersion() {
  const pkg = JSON.parse(fs.readFileSync(path.join(DESKTOP_ROOT, "package.json"), "utf-8"));
  return pkg.version;
}

function fileExistsAndSize(fp) {
  try {
    const stat = fs.statSync(fp);
    if (!stat.isFile()) return null;
    return stat.size;
  } catch {
    return null;
  }
}

/**
 * 评审收口（finding High 4）：post 阶段强制断言产物 mtime ≥ 本次 build 起始时间，
 * 防止 stale 残留误绿。
 *
 * 仅在 STABLEDGE_BUILD_START_MS 注入时生效（release.mjs 透传）；用户手工调
 * `npm run check:bundle:post` 时不强制（没有 build 起始锚点，只能弱校验存在性）。
 *
 * 容差 5 秒：极端场景文件系统时间 vs 进程时间存在抖动，避免误报。
 */
function checkArtifactFreshness(label, abs) {
  const buildStartMs = Number.parseInt(process.env.STABLEDGE_BUILD_START_MS ?? "", 10);
  if (!Number.isFinite(buildStartMs) || buildStartMs <= 0) return;
  try {
    const stat = fs.statSync(abs);
    const mtimeMs = stat.mtimeMs;
    const FUDGE_MS = 5_000;
    if (mtimeMs + FUDGE_MS < buildStartMs) {
      const ageSec = ((buildStartMs - mtimeMs) / 1000).toFixed(1);
      fail(
        `${label} 是 stale 产物（mtime 比本次 build 起始时间早 ${ageSec}s）：` +
          `${path.relative(DESKTOP_ROOT, abs)}。本次 tauri build 未生成新副本，` +
          "可能因 Cargo default-run / bundler 选错 main binary 导致漏构建——" +
          "请检查 Cargo.toml `default-run` 是否仍指向 agent-desktop。",
      );
    }
  } catch {
    // 路径不存在交给 fileExistsAndSize 那侧已经报红，不在此重复 fail。
  }
}

function readMagic(fp, n) {
  const fd = fs.openSync(fp, "r");
  try {
    const buf = Buffer.alloc(n);
    fs.readSync(fd, buf, 0, n, 0);
    return buf;
  } finally {
    fs.closeSync(fd);
  }
}

function startsWithAny(buf, magics) {
  return magics.some((m) => buf.length >= m.length && buf.subarray(0, m.length).equals(m));
}

function readPeMachine(fp) {
  const bytes = fs.readFileSync(fp);
  const peOffset = bytes.readUInt32LE(0x3c);
  if (bytes.toString("ascii", peOffset, peOffset + 4) !== "PE\u0000\u0000") return null;
  return bytes.readUInt16LE(peOffset + 4);
}

function readWindowsFileVersion(fp) {
  try {
    return execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "(Get-Item -LiteralPath $env:STABLEDGE_VERSION_FILE).VersionInfo.FileVersion",
      ],
      {
        encoding: "utf8",
        windowsHide: true,
        env: { ...process.env, STABLEDGE_VERSION_FILE: fp },
      },
    ).trim();
  } catch {
    return "";
  }
}

/** 短手 path 拼接：避免 5+ 段 path.join 长链占据多行。 */
const desktopPath = (...segs) => path.join(DESKTOP_ROOT, ...segs);

/**
 * 产物路径一律走 target-dir.mjs 解析出的绝对根，不写死 `src-tauri/target`
 * ——设了 `CARGO_TARGET_DIR` 时产物不在那里，见该模块注释。
 */
const RELEASE_DIR = resolveReleaseDir(DESKTOP_ROOT);
const bundlePath = (...segs) => path.join(RELEASE_DIR, "bundle", ...segs);

/**
 * `STABLEDGE_BUNDLE_FLAVOR=internal|me`（build-internal.mjs / build-me.mjs 传入）：按该形态的产品名与随包
 * 程序名找 macOS 产物，名字须与对应的 tauri 形态配置 / src-tauri/src/flavor.rs 一致（Me 见保护清单 §98）。
 */
const MACOS_FLAVORS = {
  release: { product: "StablEdge", suffix: "" },
  internal: { product: "StablEdge Internal", suffix: "-internal" },
  me: { product: "StablEdge Me", suffix: "-me" },
};
const BUNDLE_FLAVOR = MACOS_FLAVORS[process.env.STABLEDGE_BUNDLE_FLAVOR]
  ? process.env.STABLEDGE_BUNDLE_FLAVOR
  : "release";
const OTHER_FLAVOR = BUNDLE_FLAVOR !== "release";
const FLAVOR_SUFFIX = MACOS_FLAVORS[BUNDLE_FLAVOR].suffix;
const MACOS_PRODUCT_NAME = MACOS_FLAVORS[BUNDLE_FLAVOR].product;
const MACOS_SIDECAR_STEM = `agent-sidecar${FLAVOR_SUFFIX}`;
const MACOS_CONNECTOR_STEM = `channel-connector${FLAVOR_SUFFIX}`;

/** 报错与日志里显示仓库相对路径：绝对路径太长，读者关心的是仓库内位置。 */
const shownPath = (abs) => path.relative(DESKTOP_ROOT, abs);

// ============================================================================
// 内置 runtime 资源（agent shell runtime：python/node/git）源产物清单
// ============================================================================
/**
 * agent 的通用执行能力统一走 shell_execute + 内置 runtime（见
 * docs/工程化落地标准.md §5.3/§5.4、src-tauri/src/runtime_bin.rs）。这些 runtime
 * 二进制不入源码仓（体量原因），但 release 打包前必须已放入 src-tauri/resources/，
 * 否则装出来的包里 agent 无 python/pip/node/git 可用。pre 阶段在此硬断言其存在，
 * 与 runtime_bin.rs / resource_check.rs 的布局口径一致。
 */
const RUNTIME_RESOURCE_FILES = {
  win32: [
    path.join("python", "python.exe"),
    path.join("python", "Scripts", "pip.exe"),
    path.join("node", "node.exe"),
    path.join("node", "npm.cmd"),
    path.join("node", "npx.cmd"),
    path.join("git", "cmd", "git.exe"),
  ],
  darwin: [
    path.join("python", "bin", "python3"),
    path.join("python", "bin", "pip3"),
    path.join("node", "bin", "node"),
    path.join("node", "bin", "npm"),
    path.join("node", "bin", "npx"),
    path.join("git", "bin", "git"),
    // tauri.macos.conf.json 把它映射成 .app 内的 ripgrep/rg，并剔除 Windows 的 ripgrep/rg.exe。
    path.join("ripgrep-macos", "rg"),
    // 自编通用 ffmpeg（音视频转文字），映射成 .app 内的 ffmpeg/ffmpeg（保护清单 §51）。
    path.join("ffmpeg-macos", "ffmpeg"),
    // 内置 git 的系统配置（打开 osxkeychain），宿主启动时经 GIT_CONFIG_SYSTEM 指向它。
    path.join("git-macos", "gitconfig"),
  ],
};

function checkRuntimeResources(platform) {
  const files = RUNTIME_RESOURCE_FILES[platform];
  if (!files) {
    fail(`不支持的 platform ${platform}：无内置 runtime 资源清单。`);
    return;
  }
  for (const rel of files) {
    const resRel = path.join("src-tauri", "resources", rel);
    const abs = path.join(DESKTOP_ROOT, resRel);
    const size = fileExistsAndSize(abs);
    if (size === null) {
      fail(
        `内置 runtime 资源缺失：${resRel}。release 打包前必须放入 Python/Node/Git ` +
          "便携运行时（见 src-tauri/resources/*/README.md），否则装机后 agent 无可用 python/pip/node/git。",
      );
      continue;
    }
    info(`pre · runtime resource OK · ${resRel} (${size} bytes)`);
  }
}

/**
 * office-worker 的 node_modules 不入 git，tauri.conf.json 把 `../office-worker/node_modules/`
 * 整目录打进安装包。构建机若没在 office-worker 下装过依赖，装机后 worker 启动即报
 * ERR_MODULE_NOT_FOUND，office 工具全部 OFFICE_WORKER_UNAVAILABLE。只列 worker.mjs
 * 运行期真正 import 的包（pptx-automizer 仅 probes 使用）。
 */
const OFFICE_WORKER_DIR = "office-worker";
const OFFICE_WORKER_RUNTIME_DEPS = ["jszip", "pptxgenjs", "@xmldom/xmldom"];

function checkOfficeWorkerDeps() {
  for (const dep of OFFICE_WORKER_RUNTIME_DEPS) {
    const rel = path.join(OFFICE_WORKER_DIR, "node_modules", dep, "package.json");
    if (fileExistsAndSize(path.join(DESKTOP_ROOT, rel)) === null) {
      fail(
        `office worker 依赖缺失：${rel}。先执行 \`npm run office-worker:install\` 再打包（\`npm run release\` 会自动执行），` +
          "否则装机后 office 工具报 OFFICE_WORKER_UNAVAILABLE。",
      );
      continue;
    }
    info(`pre · office worker dep OK · ${dep}`);
  }
}

/**
 * 交叉编译时不能用目标架构的内置解释器真 import：改为看 site-packages 里是否有各模块的包目录
 * （或单文件模块）。比真 import 弱（查不出 lxml 缺失），真 import 需在目标架构机器上补做。
 */
function checkBundledPythonOfficeLibsStatic() {
  const libDir = desktopPath("src-tauri", "resources", "python", "lib");
  const sitePackages = (fs.existsSync(libDir) ? fs.readdirSync(libDir) : [])
    .filter((n) => /^python3\.\d+$/.test(n))
    .map((n) => path.join(libDir, n, "site-packages"))
    .filter((p) => fs.existsSync(p));
  if (sitePackages.length === 0) {
    fail("内置 Python 缺少 lib/python3.*/site-packages，无法静态检查 Office 库。");
    return;
  }
  const missing = PYTHON_OFFICE_LIBS.filter(
    (lib) =>
      !sitePackages.some(
        (sp) =>
          fs.existsSync(path.join(sp, lib.module)) ||
          fs.existsSync(path.join(sp, `${lib.module}.py`)),
      ),
  ).map((lib) => lib.pip);
  if (missing.length > 0) {
    fail(`内置 Python 缺少 Office 库：${missing.join(", ")}（交叉编译，静态检查 site-packages）。`);
    return;
  }
  info(
    `pre · bundled python office libs 存在（交叉编译，未实际 import）· ${PYTHON_OFFICE_LIBS.map((l) => l.pip).join(", ")}`,
  );
}

/**
 * 交叉编译时内置 runtime 的 Mach-O 必须是目标架构（按本机架构 provision 的 python / node / rg 会被
 * 原样打进 Intel 包）。只看真正的可执行文件，npm / npx / pip3 是脚本或软链。
 */
const MACOS_RUNTIME_MACHO = [
  path.join("python", "bin", "python3"),
  path.join("node", "bin", "node"),
  path.join("git", "bin", "git"),
  path.join("ripgrep-macos", "rg"),
  path.join("ffmpeg-macos", "ffmpeg"),
];

function checkMacosRuntimeArchs() {
  for (const rel of MACOS_RUNTIME_MACHO) {
    const abs = desktopPath("src-tauri", "resources", rel);
    if (fileExistsAndSize(abs) === null) continue; // 缺失已由 checkRuntimeResources 报红
    checkMacosArch(`runtime ${rel}`, abs);
  }
}

/** 随包 skill-runtime（tsx / esbuild）的检查结果转成 info / fail。 */
function reportSkillRuntime(phase, { issues, notes }) {
  for (const note of notes) info(`${phase} · ${note}`);
  for (const issue of issues) fail(issue);
}

/** 内置 Python 必须预装 python-pptx / python-docx / openpyxl；细节见 check-python-office-libs.mjs。 */
function checkBundledPythonOfficeLibs(platform) {
  if (platform === "darwin" && MACOS_CROSS) {
    checkBundledPythonOfficeLibsStatic();
    return;
  }
  const failure = describePythonOfficeFailure(checkPythonOfficeLibs({ platform }));
  if (failure) {
    fail(failure);
    return;
  }
  info(`pre · bundled python office libs OK · ${PYTHON_OFFICE_LIBS.map((l) => l.pip).join(", ")}`);
}

/**
 * 保护清单 §40：随包 CPython 必须带 macOS 12 兼容版 pypdfium2（兼容目录、.pth 钩子、版本、dylib 架构与
 * minos；非交叉时再用随包解释器强制走兼容分支实测）。细节见 check-macos-python-compat.mjs。
 */
function checkMacosBundledPythonCompat() {
  const { problems, infos } = checkMacosPythonCompat({
    root: DESKTOP_ROOT,
    target: MACOS_TARGET,
    cross: MACOS_CROSS,
  });
  for (const p of problems) fail(`macOS 12 兼容版 pypdfium2：${p}`);
  for (const line of infos) info(`pre · ${line}`);
}

/** onefile 首次启动要解压，杀毒扫描时可能十几秒；与 python/build.py 的同名上限一致。 */
const CONNECTOR_SELF_CHECK_TIMEOUT_MS = 120 * 1000;
/** 与 python/connector_app/self_check.py 的 SELF_CHECK_FLAG 同值。 */
const CONNECTOR_SELF_CHECK_FLAG = "--self-check";

/**
 * 让 connector 二进制自己证明延迟导入的依赖都在包里。
 *
 * 体积与魔数挡不住"漏打一个包"：漏了 cryptography 的连接器照样 29 MB、照样启动 healthy，
 * 只是微信收发图片全部失败。`build.py` 打完已经验过一次；这里再验，是因为发版用的
 * binaries 可能是更早一次构建留下的。
 */
function checkConnectorSelfCheck(connectorRel) {
  try {
    const out = execFileSync(path.join(DESKTOP_ROOT, connectorRel), [CONNECTOR_SELF_CHECK_FLAG], {
      encoding: "utf-8",
      timeout: CONNECTOR_SELF_CHECK_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "pipe"],
    });
    // 只认明确的 {"ok": true}：不认识这个参数的旧二进制会进控制循环、读到 stdin EOF 后
    // 静默以 0 退出，只看退出码会把它当成通过。
    if (parseSelfCheckVerdict(out) !== true) {
      throw Object.assign(new Error("没有给出自检结论（多半是不支持 --self-check 的旧构建）"), {
        stdout: out,
      });
    }
    info(`pre · connector self-check OK · ${out.trim()}`);
  } catch (e) {
    const detail = String(e.stdout ?? "").trim() || e.message;
    fail(
      `connector 自检未通过：${detail}。把缺的包加进 python/requirements-build.txt ` +
        "并登记到 connector_app/self_check.py 的 RUNTIME_MODULES，再跑 `python build.py --only connector`。",
    );
  }
}

/** 自检输出的最后一行是 JSON 结论；解析不出来返回 null。 */
function parseSelfCheckVerdict(stdout) {
  const last = String(stdout).trim().split(/\r?\n/).pop() ?? "";
  try {
    const report = JSON.parse(last);
    return typeof report?.ok === "boolean" ? report.ok : null;
  } catch {
    return null;
  }
}

// ============================================================================
// --pre：源产物校验
// ============================================================================
function checkPre(platform) {
  const triple = getHostTriple();
  if (!triple) {
    fail(`不支持的平台 ${process.platform}（P9 仅覆盖 Windows / macOS）。`);
    return;
  }
  const ext = platform === "win32" ? ".exe" : "";
  const sidecarRel = path.join("src-tauri", "binaries", `agent-sidecar-${triple}${ext}`);
  const sidecarAbs = path.join(DESKTOP_ROOT, sidecarRel);

  const size = fileExistsAndSize(sidecarAbs);
  if (size === null) {
    fail(
      `sidecar 源产物缺失：${sidecarRel}。请先在 stabledge_desktop/python/ 下跑 ` +
        "`python build.py`；若已跑过仍缺失，检查 PyInstaller --distpath 目标是否漂移。",
    );
    return;
  }
  if (size < SIDECAR_MIN_BYTES) {
    fail(
      `sidecar 源产物体积异常：${sidecarRel} = ${size} bytes (< ${SIDECAR_MIN_BYTES} bytes 基线)。` +
        " PyInstaller 可能落了空文件 / 错误打包。",
    );
    return;
  }
  const magic = readMagic(sidecarAbs, 4);
  if (platform === "win32" && !startsWithAny(magic, [PE_MAGIC])) {
    fail(`sidecar 源产物非合法 PE/EXE（开头不是 "MZ"）：${sidecarRel}`);
    return;
  }
  if (platform === "darwin" && !startsWithAny(magic, MACHO_MAGICS)) {
    fail(`sidecar 源产物非合法 Mach-O：${sidecarRel}（首 4 字节 ${magic.toString("hex")}）。`);
    return;
  }
  info(`pre · sidecar OK · ${sidecarRel} (${size} bytes, magic=${magic.toString("hex")})`);
  if (platform === "darwin" && MACOS_CROSS) checkMacosArch("sidecar", sidecarAbs);

  // Connector 也在 `externalBin` 里，缺文件时 Tauri bundler 只会抛一句路径错误；
  // 在这里先红，才能把人直接指到 `python build.py`。
  const connectorRel = path.join("src-tauri", "binaries", `channel-connector-${triple}${ext}`);
  const connectorSize = fileExistsAndSize(path.join(DESKTOP_ROOT, connectorRel));
  if (connectorSize === null) {
    fail(
      `connector 源产物缺失：${connectorRel}。请先在 stabledge_desktop/python/ 下跑 ` +
        "`python build.py`（它会同时产出 sidecar 与 connector）。",
    );
    return;
  }
  info(`pre · connector OK · ${connectorRel} (${connectorSize} bytes)`);
  if (platform === "darwin" && MACOS_CROSS) {
    // 目标架构的 connector 不在本机执行：self-check 须在目标架构机器上构建时已由 build.py 跑过。
    checkMacosArch("connector", path.join(DESKTOP_ROOT, connectorRel));
  } else {
    checkConnectorSelfCheck(connectorRel);
  }

  if (platform === "win32") {
    const helperRel = path.join("src-tauri", "binaries", `stabledge-wfp-helper-${triple}.exe`);
    const helperAbs = path.join(DESKTOP_ROOT, helperRel);
    const helperSize = fileExistsAndSize(helperAbs);
    if (helperSize === null || helperSize < WFP_HELPER_MIN_BYTES) {
      fail(`WFP Helper 缺失或体积异常：${helperRel}`);
    } else if (!startsWithAny(readMagic(helperAbs, 2), [PE_MAGIC])) {
      fail(`WFP Helper 不是合法 PE：${helperRel}`);
    } else {
      info(`pre · WFP Helper OK · ${helperRel} (${helperSize} bytes)`);
      if (readPeMachine(helperAbs) !== 0x8664) {
        fail(`WFP Helper 架构不是 x86_64：${helperRel}`);
      }
      const helperVersion = readWindowsFileVersion(helperAbs);
      if (!helperVersion.startsWith(readPackageVersion())) {
        fail(
          `WFP Helper 版本不匹配：${helperVersion || "<missing>"}，期望 ${readPackageVersion()}`,
        );
      }
      if (process.env.STABLEDGE_RELEASE_SIGNED === "1") {
        verifyWindowsSignature(helperAbs, "stabledge-wfp-helper.exe");
      }
    }
    checkThemeShellSource();
  }

  checkRuntimeResources(platform);
  if (platform === "darwin" && MACOS_CROSS) checkMacosRuntimeArchs();
  checkBundledPythonOfficeLibs(platform);
  if (platform === "darwin") checkMacosBundledPythonCompat();
  checkOfficeWorkerDeps();
  reportSkillRuntime(
    "pre",
    checkSkillRuntimeSource(DESKTOP_ROOT, { windows: platform === "win32" }),
  );

  // 同目录残留 wrong-triple 副本检查：避免把上一次 cross-build 当本次的产物。
  // 内部版 / Me 改名副本（internal-binaries.mjs / me-binaries.mjs）多一段 `internal-` / `me-`，三元组照样要对。
  const binariesDir = path.join(DESKTOP_ROOT, "src-tauri", "binaries");
  const stray = fs
    .readdirSync(binariesDir)
    .filter((n) =>
      ["agent-sidecar-", "channel-connector-"].some(
        (prefix) =>
          n.startsWith(prefix) &&
          !n.startsWith(`${prefix}${triple}`) &&
          !n.startsWith(`${prefix}internal-${triple}`) &&
          !n.startsWith(`${prefix}me-${triple}`),
      ),
    );
  if (stray.length > 0) {
    fail(
      `src-tauri/binaries/ 含过期 sidecar / connector 产物（与本次 host triple ${triple} 不符）：` +
        `${stray.join(", ")}。请清理避免被打包错的版本。`,
    );
  }
}

// ============================================================================
// --post：bundle 产物校验
// ============================================================================
/**
 * 通用安装包尺寸校验：缺失 / 太小都报红，并给 label 用于错误信息。
 * 返回 size（null 代表缺失），调用方可用于 sidecar 必占份额二次锁。
 */
function checkInstaller(abs, label) {
  const rel = shownPath(abs);
  const size = fileExistsAndSize(abs);
  if (size === null) {
    fail(`${label} 缺失：${rel}`);
    return { abs, size: null };
  }
  if (size < INSTALLER_MIN_BYTES) {
    fail(`${label} 体积过小：${rel} = ${size} bytes (< ${INSTALLER_MIN_BYTES} 基线)。`);
    return { abs, size };
  }
  checkArtifactFreshness(label, abs);
  info(`post · ${label} OK · ${rel} (${size} bytes)`);
  return { abs, size };
}

function checkUpdaterArtifact(abs, label, minBytes = 1) {
  const rel = shownPath(abs);
  const size = fileExistsAndSize(abs);
  if (size === null) {
    fail(`${label} 缺失：${rel}`);
    return;
  }
  if (size < minBytes) {
    fail(`${label} 体积异常：${rel} = ${size} bytes (< ${minBytes})`);
    return;
  }
  checkArtifactFreshness(label, abs);
  info(`post · ${label} OK · ${rel} (${size} bytes)`);
}

function resolveRequestedWindowsBundles() {
  const raw = (process.env.STABLEDGE_WINDOWS_BUNDLES || "").trim();
  if (!raw) return null;
  return [
    ...new Set(
      raw
        .split(/[,\s]+/)
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

function checkPostWindows(version) {
  const requested = resolveRequestedWindowsBundles();
  const wantNsis = !requested || requested.includes("nsis");
  const wantMsi = !requested || requested.includes("msi");

  const exeAbs = path.join(RELEASE_DIR, "agent-desktop.exe");
  const exeRel = shownPath(exeAbs);
  const exeSize = fileExistsAndSize(exeAbs);
  if (exeSize === null) fail(`Tauri 主二进制缺失：${exeRel}`);
  else if (exeSize < APP_EXE_MIN_BYTES)
    fail(`Tauri 主二进制体积异常：${exeRel} = ${exeSize} bytes (< ${APP_EXE_MIN_BYTES})`);
  else {
    checkArtifactFreshness("agent-desktop.exe", exeAbs);
    info(`post · agent-desktop.exe OK · ${exeRel} (${exeSize} bytes)`);
  }

  // Q-296：图形版安装包不带终端版（stabledge-tui / stabledge-host / 随包 WT），按 NSIS 内核清单核对。
  const terminal = checkNoTerminalInInstaller({
    nsiPath: wantNsis ? renderedNsiPath(RELEASE_DIR) : null,
  });
  for (const issue of terminal.issues) fail(issue);
  for (const note of terminal.notes) info(`post · Q-296 · ${note}`);
  // Q-316/318：反过来，命令行小程序 bin\se.exe 和旧名别名 bin\stabledge.exe 必须在，而且是控制台程序。
  const cli = checkCliInInstaller({ nsiPath: wantNsis ? renderedNsiPath(RELEASE_DIR) : null });
  for (const issue of cli.issues) fail(issue);
  for (const note of cli.notes) info(`post · Q-316 · ${note}`);

  const nsis = wantNsis ? checkPostNsis(version) : [];
  // skill-runtime 按安装清单查：只许一份 esbuild.exe、包都在 lock 里（check-bundle-skill-runtime.mjs）。
  if (wantNsis) {
    reportSkillRuntime(
      "post",
      checkSkillRuntimeInstalled(renderedNsiPath(RELEASE_DIR), DESKTOP_ROOT),
    );
    checkThemeShellInstalled();
  }
  if (!wantNsis) info("post · skipping NSIS verify (STABLEDGE_WINDOWS_BUNDLES excludes nsis)");

  let msiAbs = null;
  let msiSize = null;
  if (wantMsi) {
    const msiPath = bundlePath("msi", `StablEdge_${version}_x64_en-US.msi`);
    ({ abs: msiAbs, size: msiSize } = checkInstaller(msiPath, "MSI"));
  } else {
    info("post · skipping MSI verify (STABLEDGE_WINDOWS_BUNDLES excludes msi)");
  }

  const signed = process.env.STABLEDGE_RELEASE_SIGNED === "1";
  const pe = checkBundlePe({
    releaseDir: RELEASE_DIR,
    desktopRoot: DESKTOP_ROOT,
    triple: getHostTriple(),
    nsis: wantNsis,
    signed,
  });
  for (const note of pe.notes) info(`post · ${note}`);
  for (const issue of pe.issues) fail(issue);
  if (signed) {
    // 评审收口（review3-finding-medium2）：installer 与"installer 内的主 exe /
    // sidecar"是 Tauri bundler 的两次独立 signCommand 回调，bundler 漏调任一
    // 都会让 signtool verify 时缺签名。所以 SIGNED=1 时必须分别验：
    //   1. 主 exe 与 sidecar 源产物（bundler 在 build 阶段就地签的副本）；
    //   2. NSIS / MSI installer（bundler bundling 完成后再签的最终产物）。
    // sidecar 在 src-tauri/binaries/ 下的产物是 bundler 拷贝去 installer 的源；
    // 若 bundler 漏签 source，installer 内 sidecar 也会漏签——拿源产物验签是对
    // "installer 内 sidecar 已签"的最可靠近似（直接验 installer 内容需要解包，
    //  本切片不引入 NSIS 解包依赖）。
    verifyWindowsSignature(exeAbs, "agent-desktop.exe");
    const triple = getHostTriple();
    const sidecarAbs = desktopPath("src-tauri", "binaries", `agent-sidecar-${triple}.exe`);
    if (fileExistsAndSize(sidecarAbs) !== null) {
      verifyWindowsSignature(sidecarAbs, "agent-sidecar.exe");
    } else {
      fail(
        `SIGNED=1 但 sidecar 源产物缺失，无法验签：src-tauri/binaries/agent-sidecar-${triple}.exe`,
      );
    }
    const helperAbs = desktopPath("src-tauri", "binaries", `stabledge-wfp-helper-${triple}.exe`);
    if (fileExistsAndSize(helperAbs) !== null) {
      verifyWindowsSignature(helperAbs, "stabledge-wfp-helper.exe");
    } else {
      fail(`SIGNED=1 但 WFP Helper 源产物缺失，无法验签：${shownPath(helperAbs)}`);
    }
    const themeShellAbs = desktopPath(THEME_SHELL_BINARY);
    if (fileExistsAndSize(themeShellAbs) !== null) {
      verifyWindowsSignature(themeShellAbs, THEME_SHELL_DLL);
    } else {
      fail(`SIGNED=1 但主题扩展 DLL 源产物缺失，无法验签：${shownPath(themeShellAbs)}`);
    }
    for (const { abs, size, label } of nsis) {
      if (size !== null) verifyWindowsSignature(abs, label);
    }
    if (msiSize !== null) verifyWindowsSignature(msiAbs, "MSI");
  } else {
    info("post · skipping signature verify (STABLEDGE_RELEASE_SIGNED != 1, dry-run mode)");
  }
}

/**
 * I4：NSIS 包分成两份（见 installer-shell-release.mjs）。内核 `…-nsis.exe` 只给 updater，
 * 带 `.sig`；外壳 `…-setup.exe` 对外分发，内嵌的必须就是这份内核。`.sig` 用发行公钥验过，
 * 证明内核签完 updater 签名后没再被动过。返回两份产物，供 SIGNED=1 时验代码签名。
 */
function checkPostNsis(version) {
  const names = windowsArtifactNames(version);
  const kernelPath = bundlePath("nsis", names.kernel);
  const shellPath = bundlePath("nsis", names.setup);
  const kernel = { ...checkInstaller(kernelPath, "NSIS 内核（updater）"), label: "NSIS 内核" };
  const shell = { ...checkInstaller(shellPath, "安装器外壳"), label: "安装器外壳" };
  if (fs.existsSync(`${shellPath}${SIG_EXT}`)) {
    fail(`外壳不该有 updater 签名（只给内核签），疑似旧产物：${shownPath(shellPath)}${SIG_EXT}`);
  }
  if (kernel.size === null || shell.size === null) return [kernel, shell];
  const kernelBytes = fs.readFileSync(kernelPath);
  const issues = shellKernelIssues(fs.readFileSync(shellPath), kernelBytes);
  for (const issue of issues) fail(`${shownPath(shellPath)}：${issue}`);
  if (issues.length === 0)
    info(`post · 外壳内嵌内核 = updater 产物 · sha256 ${sha256Hex(kernelBytes)}`);
  if (process.env.STABLEDGE_UPDATER_REQUIRED === "1") {
    checkKernelUpdaterSignature(kernelPath, kernelBytes);
  } else {
    info("post · skipping updater artifact verify (STABLEDGE_UPDATER_REQUIRED != 1)");
  }
  return [kernel, shell];
}

function checkKernelUpdaterSignature(kernelPath, kernelBytes) {
  const sigPath = `${kernelPath}${SIG_EXT}`;
  checkUpdaterArtifact(sigPath, "NSIS updater signature", 64);
  if (fileExistsAndSize(sigPath) === null) return;
  const pubkey = process.env.STABLEDGE_UPDATER_PUBKEY;
  if (!pubkey) {
    fail("STABLEDGE_UPDATER_REQUIRED=1 但没有 STABLEDGE_UPDATER_PUBKEY，无法验 updater 签名。");
    return;
  }
  const issue = verifyUpdaterSignature(kernelBytes, fs.readFileSync(sigPath, "utf-8"), pubkey);
  if (issue) fail(`${shownPath(sigPath)}：${issue}`);
  else info(`post · NSIS updater signature 与内核一致（发行公钥验过）· ${shownPath(sigPath)}`);
}

/** 主题扩展 DLL 与 .sdt 图标的源产物，加 hooks.nsi / crate / 宿主 / tauri.conf.json 的标识比对。 */
function checkThemeShellSource() {
  const version = readPackageVersion();
  const pre = checkThemeShellPre(
    { desktopRoot: DESKTOP_ROOT, version },
    {
      sizeOf: fileExistsAndSize,
      readHead: readMagic,
      peMachine: readPeMachine,
      fileVersion: readWindowsFileVersion,
    },
  );
  for (const note of pre.notes) info(note);
  for (const issue of pre.issues) fail(issue);
  for (const issue of consistencyIssues({ ...readThemeShellSources(DESKTOP_ROOT), version })) {
    fail(issue);
  }
  if (pre.dll && process.env.STABLEDGE_RELEASE_SIGNED === "1") {
    verifyWindowsSignature(pre.dll, THEME_SHELL_DLL);
  }
}

/** 安装清单里要有主题扩展 DLL 和图标；清单读不出来时 check-bundle-pe 已经报了，这里不重复。 */
function checkThemeShellInstalled() {
  let files;
  try {
    files = parseInstalledFiles(fs.readFileSync(renderedNsiPath(RELEASE_DIR), "utf-8"));
  } catch {
    return;
  }
  for (const issue of themeShellInstalledIssues(files)) fail(issue);
}

/** 复用 windows-sign.mjs 的 verifyWindowsFile：WINDOWS_SIGNTOOL_PATH 优先、不走 shell、隐藏窗口。 */
function verifyWindowsSignature(installer, label) {
  const status = verifyWindowsFile(installer);
  if (status === 0) {
    info(`post · ${label} signature verify OK · ${path.relative(DESKTOP_ROOT, installer)}`);
  } else {
    fail(
      `${label} 签名验证失败（signtool verify /pa 退出 ${status}）：${path.relative(DESKTOP_ROOT, installer)}`,
    );
  }
}

/**
 * macOS 内置「电脑控制」插件：资源覆盖（tauri.macos.conf.json）必须让 .app 带 mac 版 payload——
 * 两个变体（保护清单 §39：`com.stabledge.pc-control` = macOS 14 版，`com.stabledge.pc-control.macos12`
 * = macOS 12 版）各自有 plugin.json、原生宿主 pc-host（Mach-O）、main.mjs 与 SKILL.md，且没有 Windows 版 host.ps1。
 * pc-host 静态核对部署目标（14.0 / 12.0）与 12 版不链接 ScreenCaptureKit；交叉编译时核对架构。
 * 签名模式下两个 pc-host 都必须是 Developer ID + hardened runtime（公证硬要求）。
 */
function checkMacosPcControl(appAbs, signed) {
  for (const variant of PC_CONTROL_MACOS_VARIANTS) {
    checkMacosPcControlVariant(appAbs, signed, variant);
  }
}

function checkMacosPcControlVariant(appAbs, signed, variant) {
  const pluginRoot = path.join(
    appAbs,
    "Contents",
    "Resources",
    "builtin-plugins",
    variant.bundleDir,
  );
  const worker = path.join(pluginRoot, "payload", "worker");
  const hostBin = path.join(worker, "pc-host");
  const rel = path.relative(DESKTOP_ROOT, hostBin);
  const label = `pc-host（${variant.id}）`;
  if (fileExistsAndSize(hostBin) === null) {
    fail(`.app 内缺少电脑控制宿主：${rel}（node scripts/build-pc-control-macos.mjs 未执行？）`);
    return;
  }
  for (const f of ["plugin.json", "payload/worker/main.mjs", "payload/agent/SKILL.md"]) {
    const abs = path.join(pluginRoot, ...f.split("/"));
    if (fileExistsAndSize(abs) === null) {
      fail(`.app 内电脑控制（${variant.id}）缺少 ${path.relative(DESKTOP_ROOT, abs)}`);
    }
  }
  if (fs.existsSync(path.join(worker, "host.ps1"))) {
    fail(
      ".app 内电脑控制插件是 Windows 版（含 host.ps1）：检查 tauri.macos.conf.json 的 resources 覆盖",
    );
  }
  try {
    // 版本后缀决定 12 → 14 自动换装（§39）：.app 内清单必须是该变体自己的那份
    const want = JSON.parse(
      fs.readFileSync(path.join(DESKTOP_ROOT, variant.pluginDir, "plugin.json"), "utf-8"),
    ).version;
    const got = JSON.parse(fs.readFileSync(path.join(pluginRoot, "plugin.json"), "utf-8")).version;
    if (got !== want)
      fail(`.app 内电脑控制（${variant.id}）plugin.json version=${got}，应为 ${want}`);
  } catch (e) {
    fail(`无法读取电脑控制（${variant.id}）plugin.json：${e.message}`);
  }
  try {
    const kind = execFileSync("file", ["-b", hostBin], { encoding: "utf-8" });
    if (!/Mach-O/.test(kind)) fail(`${label} 不是 Mach-O：${kind.trim()}`);
  } catch (e) {
    fail(`无法识别 ${label} 文件类型：${e.message}`);
  }
  if (MACOS_CROSS) checkMacosArch(`.app 内 ${label}`, hostBin);
  for (const problem of checkPcHostBinary(hostBin, variant)) fail(`${label}：${problem}`);
  if (signed) {
    const r = spawnSync("codesign", ["-dvv", hostBin], { encoding: "utf-8" });
    const out = `${r.stdout || ""}${r.stderr || ""}`;
    if (
      r.status !== 0 ||
      /Signature=adhoc/.test(out) ||
      !/Authority=Developer ID Application/.test(out)
    ) {
      fail(`${label} 未使用 Developer ID Application 签名`);
    } else if (!/\(runtime\)/.test(out)) {
      fail(`${label} 签名未启用 hardened runtime`);
    }
  }
  info(`post · .app 内电脑控制插件（${variant.id}）OK · ${rel}`);
}

/**
 * 便携 Node 的 npm / npx 必须真能跑：Tauri 打包会把 bin/ 下的软链解引用成脚本副本，
 * 相对 require 失效（pkg-macos.mjs 的 restorePortableNodeSymlinks 负责恢复）。
 * 在临时目录执行，避免仓库根 package.json（type: module）干扰模块类型判定。
 */
function checkMacosPortableNode(appAbs) {
  const bin = path.join(appAbs, "Contents", "Resources", "node", "bin");
  if (!fs.existsSync(path.join(bin, "node"))) {
    info("post · .app 内无便携 Node，跳过 npm / npx 自检");
    return;
  }
  if (MACOS_CROSS) {
    // 目标架构的 node 不执行；软链是否恢复仍可静态看（npm / npx 必须是指向包内的相对软链）。
    checkMacosArch(".app 内 node/bin/node", path.join(bin, "node"));
    for (const tool of ["npm", "npx"]) {
      const p = path.join(bin, tool);
      let ok;
      try {
        ok =
          fs.lstatSync(p).isSymbolicLink() &&
          !path.isAbsolute(fs.readlinkSync(p)) &&
          fs.existsSync(p);
      } catch {
        ok = false;
      }
      if (!ok) fail(`.app 内 node/bin/${tool} 不是指向包内的相对软链（软链被解引用？）`);
      else info(`post · .app 内 node/bin/${tool} 软链 OK（交叉编译，未执行）`);
    }
    return;
  }
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH || ""}` };
  for (const tool of ["npm", "npx"]) {
    const r = spawnSync(path.join(bin, tool), ["--version"], {
      cwd: os.tmpdir(),
      env,
      encoding: "utf-8",
    });
    if (r.status !== 0) {
      const why = `${r.stderr || ""}${r.stdout || ""}`.trim().split("\n").slice(-3).join(" | ");
      fail(`.app 内 node/bin/${tool} 无法运行（软链被解引用？）：${why || r.error?.message}`);
    } else {
      info(`post · .app 内 ${tool} ${r.stdout.trim()} OK`);
    }
  }
}

/**
 * `resources/ripgrep/` 里只有 Windows 的 rg.exe；mac 包曾原样带上它，找不到 `ripgrep/rg` 时退到
 * PATH，而从 Finder 启动的 App 的 PATH 里没有 rg，文件内容检索与 Agent 搜索在用户机上全挂。
 */
/**
 * 合盖助手（保护清单 §47）：Contents/MacOS/<助手> 与 Contents/Library/LaunchDaemons/<bundle id>.lidhelper.plist
 * 必须成对存在且名字对得上（App 与助手都按 .app 的 bundle id 推出 Label）；内部版不得混入正式版名字的一份。
 * 签名模式下助手须是 Developer ID + hardened runtime（ad-hoc 的助手会拒绝所有 App 连接）。
 */
function checkMacosLidHelper(appAbs, signed) {
  const helperName = `stabledge-lid-helper${FLAVOR_SUFFIX}`;
  const r = spawnSync(
    "plutil",
    ["-extract", "CFBundleIdentifier", "raw", path.join(appAbs, "Contents", "Info.plist")],
    { encoding: "utf-8" },
  );
  const bundleId = (r.stdout || "").trim();
  if (r.status !== 0 || !bundleId) {
    fail(".app Info.plist 读不到 CFBundleIdentifier，无法校验合盖助手");
    return;
  }
  const label = `${bundleId}.lidhelper`;
  const helper = path.join(appAbs, "Contents", "MacOS", helperName);
  const plist = path.join(appAbs, "Contents", "Library", "LaunchDaemons", `${label}.plist`);
  if (!fs.existsSync(helper)) fail(`.app 内缺少合盖助手 Contents/MacOS/${helperName}`);
  if (!fs.existsSync(plist)) {
    fail(`.app 内缺少合盖助手 LaunchDaemon Contents/Library/LaunchDaemons/${label}.plist`);
    return;
  }
  const read = (key) =>
    (
      spawnSync("plutil", ["-extract", key, "raw", plist], { encoding: "utf-8" }).stdout || ""
    ).trim();
  if (read("Label") !== label) fail(`合盖助手 plist 的 Label 应为 ${label}`);
  if (read("BundleProgram") !== `Contents/MacOS/${helperName}`)
    fail(`合盖助手 plist 的 BundleProgram 应为 Contents/MacOS/${helperName}`);
  if (OTHER_FLAVOR) {
    for (const stray of [
      path.join(appAbs, "Contents", "MacOS", "stabledge-lid-helper"),
      path.join(
        appAbs,
        "Contents",
        "Library",
        "LaunchDaemons",
        "com.agent-desktop.app.lidhelper.plist",
      ),
    ]) {
      if (fs.existsSync(stray))
        fail(`${MACOS_PRODUCT_NAME}.app 混入了正式版合盖助手 ${path.relative(appAbs, stray)}`);
    }
  }
  if (MACOS_CROSS) checkMacosArch(`.app 内 ${helperName}`, helper);
  if (signed) {
    const v = spawnSync("codesign", ["-dvv", helper], { encoding: "utf-8" });
    const out = `${v.stdout || ""}${v.stderr || ""}`;
    if (!/Authority=Developer ID Application/.test(out) || !/\(runtime\)/.test(out))
      fail(`合盖助手 ${helperName} 不是 Developer ID + hardened runtime 签名`);
  }
  info(`post · .app 内合盖助手 ${helperName} + ${label}.plist OK`);
}

function checkMacosRipgrep(appAbs) {
  const dir = path.join(appAbs, "Contents", "Resources", "ripgrep");
  if (fs.existsSync(path.join(dir, "rg.exe"))) {
    fail(".app 内仍带着 Windows 的 ripgrep/rg.exe（tauri.macos.conf.json 的资源剔除失效？）");
  }
  // 保护清单 §55：mac 的 rg 同样静态编入 PCRE2，许可文件须与 Windows 一样带齐。
  const missingLicenses = RIPGREP_LICENSE_FILES.filter((n) => !fs.existsSync(path.join(dir, n)));
  if (missingLicenses.length > 0) {
    fail(
      `.app 内 ripgrep/ 缺许可文件：${missingLicenses.join("、")}（查 resources/ripgrep-macos/）`,
    );
  }
  if (MACOS_CROSS) {
    checkMacosArch(".app 内 ripgrep/rg", path.join(dir, "rg"));
    return;
  }
  const r = spawnSync(path.join(dir, "rg"), ["--version"], { encoding: "utf-8" });
  if (r.status !== 0) {
    fail(`.app 内 ripgrep/rg 无法运行：${(r.stderr || r.error?.message || "").trim()}`);
  } else {
    info(`post · .app 内 ${r.stdout.split("\n")[0]} OK`);
  }
}

/**
 * mac 包里的 ffmpeg/ 只能是自编的通用二进制（保护清单 §51）：带上 Windows 的 ffmpeg.exe 就说明
 * tauri.macos.conf.json 的资源剔除失效，缺了 ffmpeg 则音视频转文字报 MEDIA_TRANSCRIBE_FFMPEG_MISSING。
 */
function checkMacosFfmpeg(appAbs) {
  const dir = path.join(appAbs, "Contents", "Resources", "ffmpeg");
  if (fs.existsSync(path.join(dir, "ffmpeg.exe"))) {
    fail(".app 内仍带着 Windows 的 ffmpeg/ffmpeg.exe（tauri.macos.conf.json 的资源剔除失效？）");
  }
  const exe = path.join(dir, "ffmpeg");
  if (fileExistsAndSize(exe) === null) {
    fail(".app 内缺少 ffmpeg/ffmpeg（tauri.macos.conf.json 的 ffmpeg-macos 映射失效？）");
    return;
  }
  if (MACOS_CROSS) {
    checkMacosArch(".app 内 ffmpeg/ffmpeg", exe);
    return;
  }
  const r = spawnSync(exe, ["-hide_banner", "-version"], { encoding: "utf-8" });
  if (r.status !== 0) {
    fail(`.app 内 ffmpeg/ffmpeg 无法运行：${(r.stderr || r.error?.message || "").trim()}`);
  } else {
    info(`post · .app 内 ${r.stdout.split("\n")[0]} OK`);
  }
}

/** .app 内的 git 读随包 gitconfig 时必须拿到 osxkeychain helper（宿主经 GIT_CONFIG_SYSTEM 指向它）。 */
function checkMacosGitConfig(appAbs) {
  const resources = path.join(appAbs, "Contents", "Resources");
  const config = path.join(resources, "git-macos", "gitconfig");
  if (!fs.existsSync(config)) {
    fail(".app 内缺少 git-macos/gitconfig（tauri.macos.conf.json 的资源映射失效？）");
    return;
  }
  if (MACOS_CROSS) {
    // 不执行目标架构 git：静态看 gitconfig 里的 helper，再校验 git 架构。
    const text = fs.readFileSync(config, "utf-8");
    if (!/^\s*helper\s*=\s*osxkeychain\s*$/m.test(text)) {
      fail(".app 内 git-macos/gitconfig 未配置 credential.helper = osxkeychain");
    } else {
      info("post · .app 内 gitconfig 含 osxkeychain（交叉编译，未执行 git）");
    }
    checkMacosArch(".app 内 git/bin/git", path.join(resources, "git", "bin", "git"));
    return;
  }
  const r = spawnSync(
    path.join(resources, "git", "bin", "git"),
    ["config", "--system", "--get-all", "credential.helper"],
    { encoding: "utf-8", env: { ...process.env, GIT_CONFIG_SYSTEM: config } },
  );
  if (r.status !== 0 || !(r.stdout || "").split("\n").includes("osxkeychain")) {
    fail(
      `.app 内 git 未读到 osxkeychain helper：${(r.stderr || r.error?.message || r.stdout || "").trim()}`,
    );
  } else {
    info("post · .app 内 git credential.helper=osxkeychain OK");
  }
}

/** 用 .app 内的 Node 真起一次 office-worker：能回一行 JSON 就说明依赖全部解析成功。 */
function checkMacosOfficeWorker(appAbs) {
  const resources = path.join(appAbs, "Contents", "Resources");
  if (MACOS_CROSS) {
    // 要用 .app 内（目标架构）的 node 才有意义，交叉时只看依赖在包内；node 架构由 checkMacosPortableNode 校验。
    const missing = [
      "worker.mjs",
      ...OFFICE_WORKER_RUNTIME_DEPS.map((d) => path.join("node_modules", d, "package.json")),
    ].filter((rel) => !fs.existsSync(path.join(resources, "office-worker", rel)));
    if (missing.length > 0) fail(`.app 内 office-worker 缺文件：${missing.join(", ")}`);
    else info("post · .app 内 office-worker 文件齐全（交叉编译，未启动）");
    return;
  }
  const r = spawnSync(path.join(resources, "node", "bin", "node"), ["worker.mjs"], {
    cwd: path.join(resources, "office-worker"),
    input: `${JSON.stringify({ id: 1, method: "__bundle_selfcheck" })}\n`,
    encoding: "utf-8",
    timeout: 30_000,
  });
  const reply = (r.stdout || "").split("\n").find((line) => line.trim().startsWith("{"));
  let ok;
  try {
    ok = JSON.parse(reply).id === 1;
  } catch {
    ok = false;
  }
  if (!ok) {
    const why = `${r.stderr || ""}`.trim().split("\n").slice(0, 3).join(" | ");
    fail(
      `.app 内 office-worker 无法启动（Office 文档预览会报 broken pipe）：${why || r.error?.message}`,
    );
  } else {
    info("post · .app 内 office-worker 启动 OK");
  }
}

/**
 * 用 .app 里那份（已重新签名、开了 hardened runtime 的）连接器再跑一次 `--self-check`。
 *
 * `--pre` 验的是 src-tauri/binaries 下未签名的源产物；签名后 onefile 解压出的
 * cryptography `_rust.abi3.so` 能否加载取决于 entitlements（disable-library-validation），
 * 只有 .app 内的二进制才验得出来，否则要等用户收发微信图片时才暴露。
 * 名称与 sidecar 一样接受带 / 不带 triple 两种形态（Tauri 2 会剥掉 triple 后缀）。
 */
function checkMacosConnectorSelfCheck(appAbs, triple, signed) {
  const candidates = [MACOS_CONNECTOR_STEM, `${MACOS_CONNECTOR_STEM}-${triple}`].flatMap((name) => [
    path.join(appAbs, "Contents", "MacOS", name),
    path.join(appAbs, "Contents", "Resources", name),
  ]);
  const bin = candidates.find((p) => fileExistsAndSize(p) !== null);
  if (!bin) {
    fail(
      `connector 未在 .app bundle 内：` +
        `${candidates.map((p) => path.relative(DESKTOP_ROOT, p)).join(" 或 ")} 都不存在。`,
    );
    return;
  }
  const rel = path.relative(DESKTOP_ROOT, bin);
  if (MACOS_CROSS) {
    // 不执行目标架构 connector；签名后自检须在目标架构机器上装包后补做（见保护清单 §38）。
    checkMacosArch(".app 内 connector", bin);
  } else {
    runMacosConnectorSelfCheck(bin, rel);
  }
  if (signed) {
    const ent = spawnSync("codesign", ["-d", "--entitlements", "-", "--xml", bin], {
      encoding: "utf-8",
    });
    const out = `${ent.stdout || ""}${ent.stderr || ""}`;
    if (ent.status !== 0 || !/com\.apple\.security\.cs\.disable-library-validation/.test(out)) {
      fail(
        `.app 内 connector 签名缺少 disable-library-validation entitlement（${rel}），` +
          "cryptography 原生扩展在 hardened runtime 下会被拒绝加载",
      );
    } else {
      info("post · .app 内 connector entitlements 含 disable-library-validation OK");
    }
  }
}

function runMacosConnectorSelfCheck(bin, rel) {
  const r = spawnSync(bin, [CONNECTOR_SELF_CHECK_FLAG], {
    cwd: os.tmpdir(),
    encoding: "utf-8",
    timeout: CONNECTOR_SELF_CHECK_TIMEOUT_MS,
    stdio: ["ignore", "pipe", "pipe"],
  });
  // 与 checkConnectorSelfCheck 相同：只认明确的 {"ok": true}，退出码 0 不算数。
  if (r.status !== 0 || parseSelfCheckVerdict(r.stdout) !== true) {
    const detail =
      `${r.stdout || ""}`.trim() ||
      `${r.stderr || ""}`.trim().split("\n").slice(-3).join(" | ") ||
      r.error?.message ||
      `exit ${r.status}`;
    fail(
      `.app 内 connector 自检未通过（${rel}）：${detail}。若 pre 阶段通过而这里失败，` +
        "多半是签名后 hardened runtime 拒绝加载原生扩展：检查 entitlements.plist 是否给 connector 生效。",
    );
  } else {
    info(`post · .app 内 connector self-check OK · ${rel} · ${r.stdout.trim().split("\n").pop()}`);
  }
}

/**
 * 主程序签名必须带齐 `src-tauri/entitlements.plist` 的每一项。`pkg-macos.mjs` 顶层重封印
 * `.app` 时若不保留 entitlements，主程序会以空权限跑在 hardened runtime 下（Apple Events
 * 被直接拒绝 -1743 等），而 `codesign --verify` 照样通过。
 */
function checkMacosMainEntitlements(appAbs) {
  const plist = fs.readFileSync(
    path.join(DESKTOP_ROOT, "src-tauri", "entitlements.plist"),
    "utf-8",
  );
  const required = [...plist.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((m) => m[1]);
  const r = spawnSync("codesign", ["-d", "--entitlements", "-", "--xml", appAbs], {
    encoding: "utf-8",
  });
  const out = `${r.stdout || ""}`;
  const missing = required.filter((key) => !out.includes(`<key>${key}</key>`));
  if (r.status !== 0 || required.length === 0 || missing.length > 0) {
    fail(
      `.app 主程序签名缺少 entitlements：${missing.join(", ") || "(读取失败)"}。` +
        "检查 pkg-macos.mjs 重封印 .app 时是否带 --preserve-metadata=entitlements",
    );
  } else {
    info(`post · .app 主程序 entitlements 齐全（${required.length} 项）OK`);
  }
}

/**
 * 交叉编译：`Contents/MacOS/` 下的主程序、sidecar、connector 都必须是目标架构——
 * 这是 `tauri build --target` 真的生效、externalBin 取对 triple 的直接证据。
 */
function checkMacosExecutableArchs(appAbs) {
  const dir = path.join(appAbs, "Contents", "MacOS");
  const entries = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  let checked = 0;
  for (const name of entries) {
    const abs = path.join(dir, name);
    if (fileExistsAndSize(abs) === null || !startsWithAny(readMagic(abs, 4), MACHO_MAGICS))
      continue;
    checkMacosArch(`.app 内 MacOS/${name}`, abs);
    checked += 1;
  }
  if (checked === 0)
    fail(`.app 内 Contents/MacOS 下没有任何 Mach-O：${path.relative(DESKTOP_ROOT, dir)}`);
}

function checkPostMacos(version) {
  const triple = getHostTriple();
  // 分发产物已从 DMG 切到 PKG（pkg-macos.mjs 产出，命名与原 dmg 一致：
  // aarch64 / x64）。Tauri 只产 .app（tauri.macos.conf.json targets=["app"]）。
  // 保护清单 §38：按目标架构取（不设 STABLEDGE_MACOS_TARGET = 本机），与 release.mjs 同一 helper。
  const arch = MACOS_TARGET.pkgArch;
  info(`post · macOS target ${describeMacosTarget(MACOS_TARGET)}`);
  // macOS 分发物是 PKG（非 DMG）：Tauri 只产 `.app`，再由 pkg-macos.mjs 封装签名，
  // 见 tauri.macos.conf.json targets=["app"] 与 docs/MacOS-only/pkg打包.md。
  const pkgRel = bundlePath("pkg", `${MACOS_PRODUCT_NAME}_${version}_${arch}.pkg`);
  const { abs: pkgAbs, size: pkgSize } = checkInstaller(pkgRel, "PKG");

  const appAbs = bundlePath("macos", `${MACOS_PRODUCT_NAME}.app`);
  if (!fs.existsSync(appAbs)) {
    fail(`${MACOS_PRODUCT_NAME}.app 缺失：${path.relative(DESKTOP_ROOT, appAbs)}`);
    return;
  }
  checkArtifactFreshness(".app", appAbs);
  info(`post · .app OK · ${path.relative(DESKTOP_ROOT, appAbs)}`);

  if (process.env.STABLEDGE_UPDATER_REQUIRED === "1") {
    const updaterArchive = bundlePath("macos", `${MACOS_PRODUCT_NAME}.app.tar.gz`);
    checkUpdaterArtifact(updaterArchive, "macOS updater archive", 1024 * 1024);
    checkUpdaterArtifact(`${updaterArchive}.sig`, "macOS updater signature", 64);
    // 保护清单 §46：updater 包必须用修好软链的 .app 重做（release.mjs step 9.5）。
    const problems = verifyUpdaterArchive(updaterArchive, appAbs, {
      codesign: process.env.STABLEDGE_RELEASE_SIGNED === "1",
    });
    for (const p of problems) fail(p);
    if (problems.length === 0) info("post · updater 包内软链与 .app 一致（npm / npx 可用）OK");
  } else {
    info("post · skipping updater artifact verify (STABLEDGE_UPDATER_REQUIRED != 1)");
  }

  // sidecar 在 .app bundle 内的合法位置：Resources/ 或 MacOS/。
  // 名称两种形态都接受：
  //   - 带 target triple（`agent-sidecar-<triple>`）：旧 Tauri / 部分平台形态；
  //   - 去 triple 的 externalBin basename（`agent-sidecar`）：Tauri 2.10 在
  //     macOS 上把 externalBin 复制进 Contents/MacOS/ 时会剥掉 triple 后缀，
  //     运行期 sidecar Command 也按 basename 解析。任一存在即通过。
  const sidecarNames = [`${MACOS_SIDECAR_STEM}-${triple}`, MACOS_SIDECAR_STEM];
  const candidates = sidecarNames.flatMap((name) => [
    path.join(appAbs, "Contents", "Resources", name),
    path.join(appAbs, "Contents", "MacOS", name),
  ]);
  const found = candidates.find((p) => fileExistsAndSize(p) !== null);
  if (!found) {
    fail(
      `sidecar 未在 .app bundle 内：` +
        `${candidates.map((p) => path.relative(DESKTOP_ROOT, p)).join(" 或 ")} 都不存在。`,
    );
  } else {
    info(`post · .app 内 sidecar OK · ${path.relative(DESKTOP_ROOT, found)}`);
  }
  if (MACOS_CROSS) checkMacosExecutableArchs(appAbs);

  checkMacosPcControl(appAbs, process.env.STABLEDGE_RELEASE_SIGNED === "1");
  checkMacosPortableNode(appAbs);
  checkMacosOfficeWorker(appAbs);
  checkMacosRipgrep(appAbs);
  checkMacosLidHelper(appAbs, process.env.STABLEDGE_RELEASE_SIGNED === "1");
  checkMacosFfmpeg(appAbs);
  checkMacosGitConfig(appAbs);
  checkMacosConnectorSelfCheck(appAbs, triple, process.env.STABLEDGE_RELEASE_SIGNED === "1");
  if (process.env.STABLEDGE_RELEASE_SIGNED === "1") checkMacosMainEntitlements(appAbs);

  // 内部版签名时也公证并 staple PKG（build-internal.mjs），与正式版同一套验证。
  if (process.env.STABLEDGE_RELEASE_SIGNED === "1") {
    // PKG 是最终分发物，必须独立验证两层：
    //   (a) `.app` codesign / spctl `--type execute`：覆盖 Developer ID Application
    //       对 .app 内部二进制 + .app 自身的签名链；
    //   (b) `.pkg` pkgutil 签名 + stapler validate + spctl `--type install`：覆盖
    //       Developer ID Installer 对安装包的签名、notarize ticket 已 staple 到
    //       .pkg、且 Gatekeeper 在安装路径上放行。
    // 只验 (a) 不能保证 .pkg 真的签名 / stapled——若有人单独跑 check-bundle 或
    // 重排顺序，仅 .app codesign 仍会误绿。
    try {
      execFileSync("codesign", ["--verify", "--strict", "--deep", appAbs], { stdio: "inherit" });
      execFileSync("spctl", ["--assess", "--type", "execute", appAbs], { stdio: "inherit" });
      info("post · macOS .app codesign + spctl OK");
    } catch (e) {
      fail(`macOS .app 签名验证失败：${e.message}`);
    }
    if (pkgSize !== null) {
      try {
        // pkgutil 确认安装包带 Developer ID Installer 签名链（非无签名 / 非 adhoc）。
        execFileSync("pkgutil", ["--check-signature", pkgAbs], { stdio: "inherit" });
        execFileSync("xcrun", ["stapler", "validate", pkgAbs], { stdio: "inherit" });
        // 安装类产物 Gatekeeper 评估用 `--type install`（区别于 .app 的 execute）。
        execFileSync("spctl", ["--assess", "--type", "install", "-vv", pkgAbs], {
          stdio: "inherit",
        });
        info(
          `post · macOS .pkg pkgutil + stapler validate + spctl OK · ${path.relative(DESKTOP_ROOT, pkgAbs)}`,
        );
      } catch (e) {
        fail(`macOS .pkg 签名 / 公证 / staple 验证失败：${e.message}`);
      }
    } else {
      fail(`SIGNED=1 但 .pkg 缺失，无法验证签名 / staple / Gatekeeper：${shownPath(pkgRel)}`);
    }
  } else {
    info("post · skipping signature verify (STABLEDGE_RELEASE_SIGNED != 1, dry-run mode)");
  }
}

function main() {
  const args = process.argv.slice(2);
  const phase = args[0];
  const platform = args[1] ?? process.platform;

  if (phase !== "--pre" && phase !== "--post") {
    console.error("[check:bundle] usage: check-bundle.mjs --pre|--post [platform]");
    process.exit(2);
  }
  if (platform !== "win32" && platform !== "darwin") {
    console.error(`[check:bundle] 不支持的 platform: ${platform}（P9 仅覆盖 win32 / darwin）。`);
    process.exit(2);
  }

  info(`phase=${phase} platform=${platform}`);
  if (phase === "--pre") {
    checkPre(platform);
  } else {
    const version = readPackageVersion();
    info(`version (from package.json) = ${version}`);
    if (platform === "win32") checkPostWindows(version);
    else checkPostMacos(version);
  }

  if (hadFailure) {
    console.error("[check:bundle] 至少一项校验未通过；上方 FAIL 行包含修复指引。");
    process.exit(1);
  }
  info(`${phase} ${platform} OK`);
}

main();
