/**
 * P10-5a：tauri-driver 子进程托管 + 关停钩子。
 *
 * 与 Tauri 官方 webdriverio 示例保持一致的"spawn → wait → kill"范式，并把
 * "解析 tauri-driver 路径 / 注册关停钩子"的样板抽到这里，避免 `wdio.conf.mjs`
 * 直接看 800 行。
 *
 * env 注入（第三轮二次评审 finding 1）：
 *   `tauri-driver` 启动后会再 spawn `msedgedriver` / `WebKitWebDriver`，
 *   解析路径同样依赖子进程 PATH。所以这里也要用 `buildE2eEnv()` prepend
 *   `~/.cargo/bin`，否则父进程 PATH 里没有 `~/.cargo/bin` 时 driver 链路
 *   会断在 tauri-driver 第一次 spawn 上。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { buildE2eEnv } from "./env.mjs";

let _tauriDriver = null;
let _stopping = false;

function resolveTauriDriverBinary() {
  const home = os.homedir();
  const exeName = process.platform === "win32" ? "tauri-driver.exe" : "tauri-driver";
  const cargoPath = path.join(home, ".cargo", "bin", exeName);
  if (fs.existsSync(cargoPath)) return cargoPath;
  return exeName;
}

export function spawnTauriDriver() {
  if (_tauriDriver) return _tauriDriver;
  const bin = resolveTauriDriverBinary();
  const child = spawn(bin, [], {
    stdio: [null, process.stdout, process.stderr],
    env: buildE2eEnv(),
  });
  child.on("error", (error) => {
    console.error("[e2e] tauri-driver error:", error);
    process.exit(1);
  });
  child.on("exit", (code) => {
    if (!_stopping) {
      console.error("[e2e] tauri-driver unexpectedly exited with code:", code);
      process.exit(1);
    }
  });
  _tauriDriver = child;
  return child;
}

export function closeTauriDriver() {
  _stopping = true;
  if (_tauriDriver && !_tauriDriver.killed) {
    try {
      _tauriDriver.kill();
    } catch {
      /* swallow: shutdown best effort */
    }
  }
  _tauriDriver = null;
}

export function registerShutdownHooks(hookFn) {
  const cleanup = () => {
    try {
      hookFn();
    } finally {
      process.exit();
    }
  };
  for (const sig of ["exit", "SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) {
    process.on(sig, cleanup);
  }
}
