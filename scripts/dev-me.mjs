#!/usr/bin/env node
/**
 * StablEdge Me dev（me 分支专有）：`--features me` + Me 配置，Vite 端口 1432（团队版 dev 占 1430、
 * 内部版 1431），cargo 产物默认写 src-tauri/target-me-dev（可用 STABLEDGE_ME_TARGET_DIR 改到别的盘），
 * 几个形态的 dev 可以同时运行。
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { syncMeBinaries } from "./me-binaries.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEV_PORT = "1432";
const TARGET_DIR_ENV = "STABLEDGE_ME_TARGET_DIR";

const gate = spawnSync(process.execPath, [path.join(root, "scripts", "check-me-flavor.mjs")], {
  cwd: root,
  stdio: "inherit",
});
if (gate.status !== 0) process.exit(gate.status ?? 1);

// tauri-build 在 dev 编译期也校验 externalBin 文件存在。
for (const name of syncMeBinaries(root)) console.log(`[dev-me] binaries: ${name}`);

const result = spawnSync(
  process.execPath,
  [
    path.join(root, "scripts", "tauri.mjs"),
    "dev",
    "--features",
    "me",
    "--config",
    path.join(root, "src-tauri", "tauri.me.conf.json"),
    "--config",
    path.join(root, "src-tauri", "tauri.me.dev.conf.json"),
    ...process.argv.slice(2),
  ],
  {
    cwd: root,
    env: {
      ...process.env,
      STABLEDGE_DEV_PORT: DEV_PORT,
      VITE_STABLEDGE_FLAVOR: "me",
      CARGO_TARGET_DIR:
        process.env[TARGET_DIR_ENV] || path.join(root, "src-tauri", "target-me-dev"),
    },
    stdio: "inherit",
    shell: false,
  },
);
process.exit(result.status ?? 1);
