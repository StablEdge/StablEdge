import { existsSync } from "fs";
import { delimiter, dirname, join, resolve } from "path";
import { fileURLToPath } from "url";
import { spawnSync } from "child_process";

// 所有调用方传的都是相对仓库根的路径（`src-tauri/Cargo.toml`、`--target-dir
// src-tauri/target-codegen`）。若从 `src-tauri/` 里调起，相对路径会二次拼接，
// 造出 `src-tauri/src-tauri/target-codegen` 这类嵌套产物目录（曾达 10 GB）。
// 固定在仓库根执行，使脚本与调用者 cwd 无关。
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const cargoBin =
  process.platform === "win32"
    ? join(process.env.USERPROFILE ?? "", ".cargo", "bin")
    : join(process.env.HOME ?? "", ".cargo", "bin");

const env = { ...process.env };
const cargoArgs = process.argv.slice(2);
// Windows 下 process.env 的键通常是 `Path`（大小写不敏感的代理只在
// process.env 本体生效，展开成普通对象后就丢了）；若这里硬写 `PATH`
// 会在子进程环境块里塞进第二个键，cargo 及其测试进程可能命中那个只含
// cargo bin 的残缺值（System32 等全部丢失）。按现有键名原地更新。
const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
if (cargoBin && existsSync(cargoBin)) {
  env[pathKey] = env[pathKey] ? `${cargoBin}${delimiter}${env[pathKey]}` : cargoBin;
}

const result = spawnSync("cargo", cargoArgs, {
  cwd: repoRoot,
  stdio: "inherit",
  env,
  shell: process.platform === "win32",
});

if (typeof result.status === "number") {
  process.exit(result.status);
}

process.exit(1);
