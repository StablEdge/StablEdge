/**
 * P10-5a：E2E 前置依赖检查。
 *
 * 设计目标：在启动 webdriverio 之前，把"系统依赖缺失"的失败显式地报出来，
 * 不要让 wdio / tauri-driver 在 socket 等待 / driver 找不到时陷入 60s
 * 超时再丢一个晦涩的栈。
 *
 * 检查项：
 *   1. Node ≥ 20（与 tsconfig target ES2022 / vitest 4 对齐）。
 *   2. Rust 工具链 `cargo`（用于 `npm run tauri build` 构建 debug 二进制）。
 *   3. `tauri-driver` 二进制可达。
 *   4. Windows: `msedgedriver` 可达。
 *      Linux:   `WebKitWebDriver` 可达。
 *      macOS:   直接报 "platform unsupported" 退出，与 Tauri 上游保持一致。
 *
 * 第三轮评审 Pass-2 修订：
 *   旧实现只用 `where.exe` / `which` 在当前进程 `process.env.PATH` 上搜索，
 *   且仅对 `tauri-driver` 做 `~/.cargo/bin` fallback。Cursor 终端从被
 *   conda activate 改写过的 shell 起子进程时，user/machine PATH 中已注册
 *   的 `~/.cargo/bin` 会被覆盖丢失，导致 `cargo` 被误报缺失。
 *
 *   新实现按"PATH → user PATH (Windows) → machine PATH (Windows) →
 *   ~/.cargo/bin → ~/.local/bin"次序逐目录扫描，把"工具实际安装但当前
 *   进程 PATH 没继承"的鲁棒性 bug 与"工具本机未安装"区分开，避免假 FAIL
 *   误导排错方向。同时在 FAIL 报文中显式列出已搜索过的目录，便于人工
 *   核对。
 *
 *   Windows 多 PATH 来源用 `reg query` 读取（避免依赖 PowerShell）。
 *
 * 任一检查失败即非零退出，并打印可读的修复指引。
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let hadFailure = false;

function fail(msg) {
  hadFailure = true;
  console.error(`[e2e:preflight] FAIL: ${msg}`);
}

function info(msg) {
  console.log(`[e2e:preflight] ${msg}`);
}

/** 读 Windows registry 中的 user / machine PATH，避免依赖外部 shell。 */
function readWindowsRegistryPath(scope) {
  if (process.platform !== "win32") return [];
  const args =
    scope === "user"
      ? ["query", "HKCU\\Environment", "/v", "Path"]
      : [
          "query",
          "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
          "/v",
          "Path",
        ];
  const r = spawnSync("reg.exe", args, { encoding: "utf-8" });
  if (r.status !== 0) return [];
  const m = r.stdout.match(/\bPath\s+REG_(?:EXPAND_)?SZ\s+(.+?)\r?\n/);
  if (!m) return [];
  return m[1]
    .split(";")
    .map((s) => s.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
}

/**
 * 列出搜索 `bin` 时使用的目录候选。
 * 顺序：当前进程 PATH → Windows user / machine 注册表 PATH → ~/.cargo/bin → ~/.local/bin。
 * 重复目录会被去重；调用方拿到的是绝对（或本机相对）目录列表，单一职责。
 */
function searchDirs() {
  const sep = process.platform === "win32" ? ";" : ":";
  const dirs = [];
  const seen = new Set();
  const push = (d) => {
    if (!d) return;
    const norm = path.resolve(d);
    if (seen.has(norm)) return;
    seen.add(norm);
    dirs.push(norm);
  };
  for (const d of (process.env.PATH ?? "").split(sep)) push(d);
  if (process.platform === "win32") {
    for (const d of readWindowsRegistryPath("user")) push(d);
    for (const d of readWindowsRegistryPath("machine")) push(d);
  }
  push(path.join(os.homedir(), ".cargo", "bin"));
  push(path.join(os.homedir(), ".local", "bin"));
  return dirs;
}

/**
 * 在 [searchDirs()] 列出的所有目录里寻找 `binBaseNames` 中任一可执行文件。
 * 返回 { found: 绝对路径 | null, scanned: 实际尝试过的目录数 }。
 */
function findBinary(binBaseNames) {
  const dirs = searchDirs();
  for (const dir of dirs) {
    for (const name of binBaseNames) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(candidate)) {
        try {
          const stat = fs.statSync(candidate);
          if (stat.isFile()) return { found: candidate, scanned: dirs.length };
        } catch {
          // ignore inaccessible
        }
      }
    }
  }
  return { found: null, scanned: dirs.length };
}

function checkNode() {
  const major = Number.parseInt(process.versions.node.split(".")[0], 10);
  if (Number.isNaN(major) || major < 20) {
    fail(`Node.js ${process.versions.node} 不满足 >= 20.x；请升级到 Node 20 LTS 或更高。`);
    return;
  }
  info(`Node.js ${process.versions.node} ✓`);
}

function checkCargo() {
  const names = process.platform === "win32" ? ["cargo.exe", "cargo"] : ["cargo"];
  const { found, scanned } = findBinary(names);
  if (!found) {
    fail(
      `未找到 \`cargo\`（已扫描 ${scanned} 个目录，含进程 PATH / Windows 注册表 PATH / ~/.cargo/bin / ~/.local/bin）；` +
        "请确认已通过 https://rustup.rs/ 安装 Rust 工具链，并把 ~/.cargo/bin 加入 PATH。",
    );
    return;
  }
  info(`cargo ✓ (${found})`);
}

function checkTauriDriver() {
  const names =
    process.platform === "win32" ? ["tauri-driver.exe", "tauri-driver"] : ["tauri-driver"];
  const { found, scanned } = findBinary(names);
  if (!found) {
    fail(
      `未找到 \`tauri-driver\`（已扫描 ${scanned} 个目录，含进程 PATH / Windows 注册表 PATH / ~/.cargo/bin / ~/.local/bin）；` +
        "请执行 `cargo install tauri-driver --locked`。安装完会落到 ~/.cargo/bin/tauri-driver(.exe)，本脚本会自动找到。",
    );
    return;
  }
  info(`tauri-driver ✓ (${found})`);

  try {
    execFileSync(found, ["--help"], { stdio: ["ignore", "ignore", "pipe"] });
  } catch (e) {
    fail(`执行 \`${found} --help\` 失败：${e?.message ?? e}。请重新安装 tauri-driver。`);
  }
}

function checkPlatformDriver() {
  if (process.platform === "win32") {
    const { found, scanned } = findBinary(["msedgedriver.exe", "msedgedriver"]);
    if (!found) {
      fail(
        `Windows 缺少 \`msedgedriver\`（已扫描 ${scanned} 个目录）；` +
          "请安装版本与系统 Edge **严格一致**的 msedgedriver——推荐直接从 " +
          "`https://msedgedriver.microsoft.com/<EDGE_VERSION>/edgedriver_win64.zip` 下载并解压 " +
          "`msedgedriver.exe` 到 `~/.cargo/bin`（preflight 会自动从该目录兜底）。" +
          'Edge 版本可由 `(Get-Item "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe").VersionInfo.FileVersion` 取到。' +
          "**不要**走 `cargo install --git https://github.com/chippers/msedgedriver-tool`：" +
          "它取的是 latest 版本，不保证与系统 Edge 严格同版本，错位会让 WebDriver 会话挂起。",
      );
      return;
    }
    info(`msedgedriver ✓ (${found})`);
    return;
  }
  if (process.platform === "linux") {
    const { found, scanned } = findBinary(["WebKitWebDriver"]);
    if (!found) {
      fail(
        `Linux 缺少 \`WebKitWebDriver\`（已扫描 ${scanned} 个目录）；` +
          "Debian/Ubuntu: `sudo apt-get install -y webkit2gtk-driver`；Fedora 40+: `sudo dnf install -y webkit2gtk-driver`；Arch: `sudo pacman -S webkit2gtk-4.1`。",
      );
      return;
    }
    info(`WebKitWebDriver ✓ (${found})`);
    return;
  }
  fail(
    "macOS / 其它平台：Tauri WebDriver 仅支持 Windows / Linux（缺 WKWebView 驱动），P10-5a 在此平台不允许跑 E2E。",
  );
}

info(`platform=${process.platform} arch=${process.arch}`);
checkNode();
checkCargo();
checkTauriDriver();
checkPlatformDriver();

if (hadFailure) {
  console.error(
    "\n[e2e:preflight] 至少一项前置依赖未就绪；上方 FAIL 行包含修复指引。请处理后重试。",
  );
  process.exit(1);
}

info("所有前置依赖检查通过，可继续 `npm run test:e2e:smoke`。");
