/**
 * P10-5a：Tauri + WebdriverIO 配置。
 *
 * 设计原则：
 *   - 与 Tauri 官方 webdriverio 示例（v2.tauri.app/develop/tests/webdriver/example/webdriverio）
 *     的范式保持一致：onPrepare 阶段 `npm run tauri build -- --debug --no-bundle`
 *     构建 debug 二进制；beforeSession spawn `tauri-driver`；afterSession kill。
 *   - 不引入 `@wdio/tauri-service`：那个 service 要求应用端实现一组
 *     `getWindowBounds` / `setWindowBounds` 等额外 IPC 命令，超出 P10-5a 范围。
 *   - 配置文件用 `.mjs` 而非 `.ts`，避免为 wdio 单独引入 ts-node loader；
 *     plan 中的 `wdio.conf.ts` 是结构建议，落地为 mjs 已在执行记录中说明。
 *   - macOS 不支持：直接抛错退出，与 Tauri 上游一致。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { spawnTauriDriver, closeTauriDriver, registerShutdownHooks } from "./helpers/process.mjs";
import { buildE2eEnv } from "./helpers/env.mjs";
import { createE2eDataDir, purgeE2eKeyring, removeE2eDataDir } from "./helpers/data-dir.mjs";
import {
  E2E_TAURI_CONFIG_EXAMPLE_FILE_NAME,
  E2E_TAURI_CONFIG_MARKER_ENV,
  E2E_TAURI_CONFIG_REL_PATH,
  SCRIPTS_DIR_NAME,
} from "../scripts/check-release-e2e-config.mjs";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");

if (process.platform === "darwin") {
  console.error(
    "[e2e] macOS 不支持 Tauri WebDriver（缺 WKWebView driver）；请改用 Windows / Linux 节点。",
  );
  process.exit(1);
}

const CARGO_TARGET_DIR = process.env.CARGO_TARGET_DIR
  ? path.resolve(PROJECT_ROOT, process.env.CARGO_TARGET_DIR)
  : path.join(PROJECT_ROOT, "src-tauri", "target");
/** debug 二进制构建命令（不含 e2e 配置）。 */
const TAURI_DEBUG_BUILD_CMD = "npm run tauri -- build --debug --no-bundle";
/** tauri CLI 合并配置参数名。 */
const TAURI_CONFIG_FLAG = "--config";
const E2E_TAURI_CONFIG_PATH = path.join(PROJECT_ROOT, E2E_TAURI_CONFIG_REL_PATH);

/**
 * 组装 onPrepare 的构建命令与环境：e2e 专用配置存在时追加 `--config`，
 * 并设置标记变量供 check:release 识别（只允许 dev 渠道 debug 构建带它）。
 */
function resolveE2eBuild() {
  const env = buildE2eEnv();
  if (!fs.existsSync(E2E_TAURI_CONFIG_PATH)) {
    console.warn(
      `[e2e] 未找到 ${E2E_TAURI_CONFIG_REL_PATH}：按原行为构建；测试服务器在内网（http）时登录会报「无法连接到任何服务器」。` +
        `生成方法见 e2e/README.md（模板 ${SCRIPTS_DIR_NAME}/${E2E_TAURI_CONFIG_EXAMPLE_FILE_NAME}）。`,
    );
    return { cmd: TAURI_DEBUG_BUILD_CMD, env };
  }
  console.log(`[e2e] 使用 e2e 专用配置 ${E2E_TAURI_CONFIG_REL_PATH}`);
  return {
    cmd: `${TAURI_DEBUG_BUILD_CMD} ${TAURI_CONFIG_FLAG} ${E2E_TAURI_CONFIG_REL_PATH}`,
    env: { ...env, [E2E_TAURI_CONFIG_MARKER_ENV]: E2E_TAURI_CONFIG_REL_PATH },
  };
}

/**
 * 本进程在 onPrepare 建的 e2e 数据目录。只有 launcher 进程会赋值；worker 也会加载本文件，
 * 但不建也不删，避免某个 worker 退出时把还在用的目录删掉。
 */
let ownedDataDir = null;

/** 删数据目录并清 e2e 凭据；可重复调用（onComplete 与退出钩子都会走到）。 */
function cleanupOwnedDataDir() {
  const dir = ownedDataDir;
  ownedDataDir = null;
  if (!dir) return;
  try {
    const removed = purgeE2eKeyring();
    if (removed > 0) console.log(`[e2e] 已清理 ${removed} 条 e2e keyring 凭据`);
  } finally {
    removeE2eDataDir(dir);
  }
}

const APP_PATH = path.join(
  CARGO_TARGET_DIR,
  "debug",
  process.platform === "win32" ? "agent-desktop.exe" : "agent-desktop",
);

export const config = {
  runner: "local",
  hostname: "127.0.0.1",
  port: 4444,

  specs: [path.join(__dirname, "specs", "**", "*.spec.mjs")],
  exclude: [],

  maxInstances: 1,
  capabilities: [
    {
      maxInstances: 1,
      "tauri:options": {
        application: APP_PATH,
      },
    },
  ],

  logLevel: "info",
  bail: 0,
  waitforTimeout: 30_000,
  connectionRetryTimeout: 120_000,
  connectionRetryCount: 3,

  framework: "mocha",
  reporters: ["spec"],
  mochaOpts: {
    ui: "bdd",
    // 与 specs/smoke.spec.mjs 的 MAIN_SHELL_TIMEOUT_MS=180s 留 11% 余量；
    // 单 case 内还要叠加 webdriver 命令本身的轮询开销与登录子流程时延。
    timeout: 200_000,
  },

  /**
   * 构建 debug 二进制；如果已存在 `--no-bundle` 仍会触发增量编译。
   * 任何编译失败让 wdio 直接退出，不进入 webdriver 阶段。
   *
   * Windows 实现细节：
   *   1) `shell: true` + 单一字符串命令走 cmd.exe，避免
   *      `spawnSync("npm.cmd", [...], { shell: false })` 在 PowerShell 宿主
   *      下被 stdio inherit 污染（Tauri CLI 把 "Looking up installed tauri
   *      packages..." 写到 stderr，PowerShell 会把它当 RemoteException 让父
   *      进程退出码异常）；
   *   2) 不再依赖父进程是 cmd / pwsh / bash，统一以子 shell 解析命令行；
   *   3) `env: buildE2eEnv()` 把 `~/.cargo/bin` prepend 进子进程 PATH，
   *      防止"preflight 已经从注册表 / `~/.cargo/bin` 兜底找到 cargo，但
   *      onPrepare 子进程仍继承父进程的原始 PATH 而找不到 cargo"——这条
   *      会让 `npm run test:e2e:smoke` 在某些 shell 上 preflight 绿、
   *      onPrepare 立刻红的复跑断层（第三轮二次评审 finding 1）。
   *   4) `src-tauri/tauri.e2e.conf.json` 存在时追加 `--config`（放通测试服务器的
   *      CSP 与内联 capability，见 resolveE2eBuild）；不存在时打印提示并保持原行为。
   */
  onPrepare: () => {
    const { cmd, env } = resolveE2eBuild();
    const result = spawnSync(cmd, [], {
      cwd: PROJECT_ROOT,
      stdio: "inherit",
      shell: true,
      env,
    });
    if (result.status !== 0) {
      console.error("[e2e] tauri build (debug, no-bundle) failed; aborting.");
      process.exit(result.status ?? 1);
    }
    // 构建之后再建目录：变量只进被测应用（worker → tauri-driver → app 继承），不进构建环境。
    ownedDataDir = createE2eDataDir();
    console.log(`[e2e] 独立数据目录：${ownedDataDir}`);
  },

  /** 测试结束（无论成败）删除数据目录与 e2e 凭据；STABLEDGE_E2E_KEEP_DATA=1 时保留。 */
  onComplete: () => {
    cleanupOwnedDataDir();
  },

  beforeSession: () => {
    spawnTauriDriver();
  },

  afterSession: () => {
    closeTauriDriver();
  },
};

// 中断（Ctrl+C / 异常退出）时 onComplete 可能走不到，退出钩子里兼做清理。
registerShutdownHooks(() => {
  try {
    closeTauriDriver();
  } finally {
    cleanupOwnedDataDir();
  }
});

void os; // 显式占位，保留 import 以便后续若需要 platform-aware capability 调整。
