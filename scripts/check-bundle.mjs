#!/usr/bin/env node
/**
 * P9-3：bundle 产物两段校验。
 *
 * 子命令：
 *   --pre  <platform>  在 `tauri build` 之前调，看源产物
 *                       （src-tauri/binaries 下的 sidecar 文件）。
 *   --post <platform>  在 `tauri build` 之后调，看 bundle 产物
 *                       （NSIS / MSI / DMG / .app + 体积基线 + 可选签名 verify）。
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

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  checkSkillRuntimeInstalled,
  checkSkillRuntimeSource,
} from "./check-bundle-skill-runtime.mjs";
import {
  checkPythonOfficeLibs,
  describePythonOfficeFailure,
  PYTHON_OFFICE_LIBS,
} from "./check-python-office-libs.mjs";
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
 * 完整 NSIS / MSI / DMG 安装包下界（≥ 30 MB）。
 *
 * 经验值：当前 sidecar 23 MB（PyInstaller 单文件）+ 主 exe 26 MB + 前端 dist
 * 经 NSIS LZMA solid 压缩后 ≈ 40 MB；漏 sidecar 时 installer 会跌到 18-22 MB
 * 量级，30 MB 基线能稳定区分。MSI 压缩比与 NSIS 接近，沿用同基线。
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
 * 与 python/build.py 的 target 命名规则严格对齐：
 *   Windows  → x86_64-pc-windows-msvc
 *   macOS    → aarch64-apple-darwin / x86_64-apple-darwin
 * 不调 `rustc -vV`，避免对 Rust toolchain 的硬依赖（pre/post 都跑得起）。
 */
function getHostTriple() {
  if (process.platform === "win32") return "x86_64-pc-windows-msvc";
  if (process.platform === "darwin") {
    return process.arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
  }
  return null;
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

/** 随包 skill-runtime（tsx / esbuild）的检查结果转成 info / fail。 */
function reportSkillRuntime(phase, { issues, notes }) {
  for (const note of notes) info(`${phase} · ${note}`);
  for (const issue of issues) fail(issue);
}

/** 内置 Python 必须预装 python-pptx / python-docx / openpyxl；细节见 check-python-office-libs.mjs。 */
function checkBundledPythonOfficeLibs(platform) {
  const failure = describePythonOfficeFailure(checkPythonOfficeLibs({ platform }));
  if (failure) {
    fail(failure);
    return;
  }
  info(`pre · bundled python office libs OK · ${PYTHON_OFFICE_LIBS.map((l) => l.pip).join(", ")}`);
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
  checkConnectorSelfCheck(connectorRel);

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
  checkBundledPythonOfficeLibs(platform);
  checkOfficeWorkerDeps();
  reportSkillRuntime(
    "pre",
    checkSkillRuntimeSource(DESKTOP_ROOT, { windows: platform === "win32" }),
  );

  // 同目录残留 wrong-triple 副本检查：避免把上一次 cross-build 当本次的产物。
  const binariesDir = path.join(DESKTOP_ROOT, "src-tauri", "binaries");
  const stray = fs
    .readdirSync(binariesDir)
    .filter((n) =>
      ["agent-sidecar-", "channel-connector-"].some(
        (prefix) => n.startsWith(prefix) && !n.startsWith(`${prefix}${triple}`),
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

function checkPostMacos(version) {
  const triple = getHostTriple();
  // Tauri DMG 文件名按 arch 字段：aarch64 → "aarch64"，x86_64 → "x64"
  const arch = process.arch === "arm64" ? "aarch64" : "x64";
  const { abs: dmgAbs, size: dmgSize } = checkInstaller(
    bundlePath("dmg", `StablEdge_${version}_${arch}.dmg`),
    "DMG",
  );

  const appAbs = bundlePath("macos", "StablEdge.app");
  if (!fs.existsSync(appAbs)) {
    fail(`StablEdge.app 缺失：${path.relative(DESKTOP_ROOT, appAbs)}`);
    return;
  }
  checkArtifactFreshness(".app", appAbs);
  info(`post · .app OK · ${path.relative(DESKTOP_ROOT, appAbs)}`);

  if (process.env.STABLEDGE_UPDATER_REQUIRED === "1") {
    const updaterArchive = bundlePath("macos", "StablEdge.app.tar.gz");
    checkUpdaterArtifact(updaterArchive, "macOS updater archive", 1024 * 1024);
    checkUpdaterArtifact(`${updaterArchive}.sig`, "macOS updater signature", 64);
  } else {
    info("post · skipping updater artifact verify (STABLEDGE_UPDATER_REQUIRED != 1)");
  }

  // sidecar 在 .app bundle 内的两处合法位置（Tauri v2 默认 Resources/，
  // 也允许 MacOS/）。任一存在即通过；都不在直接红。
  const sidecarBase = `agent-sidecar-${triple}`;
  const candidates = [
    path.join(appAbs, "Contents", "Resources", sidecarBase),
    path.join(appAbs, "Contents", "MacOS", sidecarBase),
  ];
  const found = candidates.find((p) => fileExistsAndSize(p) !== null);
  if (!found) {
    fail(
      `sidecar 未在 .app bundle 内：` +
        `${candidates.map((p) => path.relative(DESKTOP_ROOT, p)).join(" 或 ")} 都不存在。`,
    );
  } else {
    info(`post · .app 内 sidecar OK · ${path.relative(DESKTOP_ROOT, found)}`);
  }

  if (process.env.STABLEDGE_RELEASE_SIGNED === "1") {
    // 评审第七轮 finding Medium 收口：DMG 是最终分发物，必须独立验证：
    //   (a) `.app` codesign / spctl `--type execute`：覆盖 bundler 内部签名链；
    //   (b) `.dmg` stapler validate + spctl `--type open`：覆盖 notarize ticket
    //       已 staple 到 .dmg + Gatekeeper 在最终安装路径上能放行。
    // 只验 (a) 不能保证 .dmg 真的 stapled——release.mjs 串了 notarize-macos.mjs
    // 但若有人单独跑 check-bundle 或重排顺序，仅 .app codesign 仍会误绿。
    try {
      execFileSync("codesign", ["--verify", "--strict", "--deep", appAbs], { stdio: "inherit" });
      execFileSync("spctl", ["--assess", "--type", "execute", appAbs], { stdio: "inherit" });
      info("post · macOS .app codesign + spctl OK");
    } catch (e) {
      fail(`macOS .app 签名验证失败：${e.message}`);
    }
    if (dmgSize !== null) {
      try {
        execFileSync("xcrun", ["stapler", "validate", dmgAbs], { stdio: "inherit" });
        execFileSync(
          "spctl",
          ["--assess", "--type", "open", "--context", "context:primary-signature", "-vv", dmgAbs],
          { stdio: "inherit" },
        );
        info(
          `post · macOS .dmg stapler validate + spctl OK · ${path.relative(DESKTOP_ROOT, dmgAbs)}`,
        );
      } catch (e) {
        fail(`macOS .dmg 公证 / staple 验证失败：${e.message}`);
      }
    } else {
      fail(
        `SIGNED=1 但 .dmg 缺失，无法验证 staple / Gatekeeper：${path.relative(DESKTOP_ROOT, dmgAbs)}`,
      );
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
