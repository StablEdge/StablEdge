#!/usr/bin/env node
/**
 * 把 MH 组件（stabledge_mh wheel）和它锁定的依赖装进 Me 的 Python 测试环境 `python/.venv`。
 *
 * 出包时组件和依赖装在 build_venv 里（见 python/build_extras.py），测试环境原来没有，导致对真组件
 * 启动的那条测试（app/llm/core/test_mh_boot_wheel.py）只能跳过。维护者 12-11 定：跑全量门禁的环境里
 * 也装上，和出包一致：
 *   1. 先校验 `src-tauri/resources/stabledge-mh/`（正式包、带依赖锁），不对就不装；
 *   2. `pip install --require-hashes -r requirements.lock.txt`：依赖按锁的版本和 hash 装，
 *      与出包时 build_venv 里的版本一致（共用包会被拉到锁的版本）；
 *   3. `pip install --no-deps --force-reinstall <wheel>`：组件本体。
 * 装完在 venv 里记一份 stamp（wheel 与锁的 sha256），输入没变时直接跳过；`--force` 强制重装。
 *
 * 用法：node scripts/me-test-venv.mjs [--force]
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { MH_BUNDLE_REL, REQUIREMENTS_LOCK, sha256, verifyMhBundle } from "./me-mh-bundle.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const VENV = path.join(ROOT, "python", ".venv");
const STAMP = path.join(VENV, ".me-mh-stamp");
const PYTHON =
  process.platform === "win32"
    ? path.join(VENV, "Scripts", "python.exe")
    : path.join(VENV, "bin", "python");

function fail(message) {
  console.error(`[me-test-venv] ${message}`);
  process.exit(1);
}

function pip(args) {
  const result = spawnSync(
    PYTHON,
    ["-m", "pip", "install", "--disable-pip-version-check", ...args],
    {
      stdio: "inherit",
      windowsHide: true,
    },
  );
  if (result.status !== 0) fail(`pip install 失败（退出码 ${result.status}）：${args.join(" ")}`);
}

if (!fs.existsSync(PYTHON)) fail(`找不到测试环境 ${PYTHON}`);
const bundle = verifyMhBundle(ROOT, { requireRelease: true, requireLock: true });
if (bundle.failures.length) fail(`MH 组件目录校验不过：\n  ${bundle.failures.join("\n  ")}`);

const dir = path.join(ROOT, MH_BUNDLE_REL);
const wheels = fs.readdirSync(dir).filter((name) => name.endsWith(".whl"));
if (wheels.length !== 1) fail(`${MH_BUNDLE_REL} 里应当正好一个 wheel，现在是 ${wheels.length} 个`);
const wheel = path.join(dir, wheels[0]);
const lock = path.join(dir, REQUIREMENTS_LOCK);
const stamp = `${wheels[0]} ${sha256(fs.readFileSync(wheel))}\n${REQUIREMENTS_LOCK} ${sha256(fs.readFileSync(lock))}\n`;

if (
  !process.argv.includes("--force") &&
  fs.existsSync(STAMP) &&
  fs.readFileSync(STAMP, "utf8") === stamp
) {
  console.log(`[me-test-venv] 已是 ${wheels[0]}，跳过`);
  process.exit(0);
}
fs.rmSync(STAMP, { force: true });
pip(["--require-hashes", "-r", lock]);
pip(["--no-deps", "--force-reinstall", wheel]);
fs.writeFileSync(STAMP, stamp);
console.log(`[me-test-venv] 已装 ${wheels[0]} 及锁定依赖`);
