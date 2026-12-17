#!/usr/bin/env node
/**
 * Tauri CLI 入口。
 *
 * `npm run tauri dev` 自动合并 updater 配置，并开启前端更新开关；
 * policy 与正式包统一走生产 HTTPS 网关，避免 dev / release 环境漂移。
 * build/release 命令原样透传，生产 updater 仍只由 release.mjs 的 ENV 注入。
 *
 * 合并配置**不覆盖 `version`**：`app.package_info().version` 是「设置 → 关于」
 * 展示的唯一来源，dev 里钉一个旧版本号会让关于页显示与 `tauri.conf.json`
 * 不一致的版本。要拿旧版本号试 updater 流程，请自带 `--config`。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { warnStaleDebugSidecar } from "./sidecar-staleness.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const isDev = args[0] === "dev";
const hasConfig = args.some((arg) => arg === "--config" || arg.startsWith("--config="));
const command = process.execPath;
const cliArgs = [path.join(root, "node_modules", "@tauri-apps", "cli", "tauri.js"), ...args];
const env = { ...process.env };

// StablEdge Me（dev-me 注入形态）走 GitHub Releases，出包时更新开关为 0；dev 也不接团队版的更新策略。
const isMe = env.VITE_STABLEDGE_FLAVOR === "me";

if (isDev) {
  // 只警告不阻断：自定义 CARGO_TARGET_DIR 里可能残留旧的冻结 sidecar。
  warnStaleDebugSidecar({ env, cwd: root });
}

if (isDev && !isMe) {
  env.VITE_STABLEDGE_UPDATER_ENABLED = "1";
  // 团队版 dev 更新配置不进 Me 公开导出树；没有就照常不叠。
  const teamDevUpdaterConf = path.join(root, "scripts", "tauri.updater.dev.conf.json");
  if (!hasConfig && fs.existsSync(teamDevUpdaterConf)) {
    cliArgs.push("--config", teamDevUpdaterConf);
  }
}

const result = spawnSync(command, cliArgs, {
  cwd: root,
  env,
  stdio: "inherit",
  shell: false,
});

if (result.error) {
  console.error(`[tauri-cli] ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
