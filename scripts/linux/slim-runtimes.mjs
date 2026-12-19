#!/usr/bin/env node
/**
 * 内置运行时进包前的瘦身（瘦身-8、瘦身-9 里归运行时的那部分），出包流程里排在冻结辅助程序之后：
 *   1. 按 runtimes-constants.mjs 的 AFTER_FREEZE_OMIT_RULES 去掉文件（解释器的共享库和它的空壳）。不放在
 *      prepare-runtimes 里删：冻结用的 PyInstaller 要用它；冻结出来的程序带着自己那一份，之后删不影响它们。
 *      删法和 prepare-runtimes 同一套（runtimes-omit.mjs）：对不上就一个都不删、整体失败。
 *   2. 去掉 node 的符号表和调试段（strip --strip-all）。python3 不去：上游 install_only_stripped 已去过，GNU strip
 *      2.42 再去会写坏符号版本信息，python3 起不来（exit 127；--strip-debug 也一样，12-03 p1203c 实测）。
 *   3. 冒烟：python3 导入 ssl、sqlite3、ctypes（三个都靠扩展模块和系统库），node -e 能执行；和装后检查
 *      （package-probes.mjs）用同一句、核同一行输出。不写字节码缓存。
 * 主程序、宿主、客户端和小程序是 Rust 编的，在各自编译时去符号（出包流程给 cargo 的发布档设 strip），不在这里。
 *
 * 用法（在仓库根执行，只在 Linux x86_64 上，资源目录要是刚由 prepare-runtimes 准备好的）：
 *   node scripts/linux/slim-runtimes.mjs
 * 要求：strip（binutils）。退出码：0 成功，1 失败，3 平台或架构不支持。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  NODE_EVAL_CHECK,
  NODE_EVAL_OK,
  PYTHON_IMPORT_CHECK,
  PYTHON_IMPORT_OK,
} from "./package-probes.mjs";
import {
  AFTER_FREEZE_OMIT_RULES,
  NODE_BIN_DIR,
  NODE_EXE,
  PROBE_TIMEOUT_MS,
  PYTHON_BIN_DIR,
  PYTHON_EXE,
  RESOURCES_REL,
  RUNTIME,
  RUNTIME_NAMES,
  SUPPORTED_PLATFORM,
  TARGET_REL,
} from "./runtimes-constants.mjs";
import { PrepareError } from "./runtimes-core.mjs";
import { omitFiles } from "./runtimes-omit.mjs";

export const EXIT = { OK: 0, FAILED: 1, UNSUPPORTED_PLATFORM: 3 };
export const STRIP_COMMAND = "strip";
/** 去掉全部符号表和调试段；动态符号表是加载要用的，strip 不碰它。 */
export const STRIP_ARGS = ["--strip-all"];
/** 冒烟时不往内置 Python 的目录里写字节码缓存（那个目录整个进包），也不读用户自己装的库。 */
export const PYTHON_SMOKE_ENV = { PYTHONDONTWRITEBYTECODE: "1", PYTHONNOUSERSITE: "1" };

const LOG_PREFIX = "[slim-runtimes]";
const SUPPORTED_ARCH = "x64";
const BYTES_PER_MIB = 1024 * 1024;

class SlimError extends Error {}

/**
 * 要做的事，不碰磁盘：omit 是 [{ name, targetDir, rules }]（只列有规则的运行时），strip 是要去符号的程序，
 * smoke 是 [{ label, command, args, env, expect }]（expect 是标准输出去掉首尾空白后应有的那一行）。
 */
export function slimPlan(repoRoot) {
  const resources = path.join(repoRoot, ...RESOURCES_REL);
  const targetDir = (name) => path.join(resources, ...TARGET_REL[name]);
  const python = path.join(targetDir(RUNTIME.PYTHON), PYTHON_BIN_DIR, PYTHON_EXE);
  const node = path.join(targetDir(RUNTIME.NODE), NODE_BIN_DIR, NODE_EXE);
  return {
    omit: RUNTIME_NAMES.filter((name) => AFTER_FREEZE_OMIT_RULES[name].length > 0).map((name) => ({
      name,
      targetDir: targetDir(name),
      rules: AFTER_FREEZE_OMIT_RULES[name],
    })),
    strip: [node],
    smoke: [
      {
        label: "python3 导入 ssl、sqlite3、ctypes",
        command: python,
        args: ["-c", PYTHON_IMPORT_CHECK],
        env: PYTHON_SMOKE_ENV,
        expect: PYTHON_IMPORT_OK,
      },
      {
        label: "node -e",
        command: node,
        args: ["-e", NODE_EVAL_CHECK],
        env: {},
        expect: NODE_EVAL_OK,
      },
    ],
  };
}

/** 一次冒烟的结果合不合格：合格返回 null，否则返回原因。result 是 spawnSync 的返回。 */
export function smokeProblem(smoke, result) {
  const actual = String(result.stdout ?? "").trim();
  if (!result.error && result.status === 0 && actual === smoke.expect) return null;
  const reason = result.error ? result.error.message : `exit=${result.status}`;
  const stderr = String(result.stderr ?? "").trim();
  return (
    `${smoke.label}：应打出 "${smoke.expect}"，实际 "${actual}"（${reason}）` +
    (stderr ? `，标准错误：${stderr}` : "")
  );
}

function log(message) {
  console.log(`${LOG_PREFIX} ${message}`);
}

function mib(bytes) {
  return `${(bytes / BYTES_PER_MIB).toFixed(1)} MiB`;
}

function strip(file) {
  const before = fs.statSync(file).size;
  const result = spawnSync(STRIP_COMMAND, [...STRIP_ARGS, file], { stdio: "inherit" });
  if (result.error || result.status !== 0) {
    const reason = result.error ? result.error.message : `exit=${result.status}`;
    throw new SlimError(`${STRIP_COMMAND} ${file} 失败（${reason}）`);
  }
  log(`去符号：${file} ${mib(before)} → ${mib(fs.statSync(file).size)}`);
}

function main() {
  if (process.platform !== SUPPORTED_PLATFORM || process.arch !== SUPPORTED_ARCH) {
    console.error(
      `${LOG_PREFIX} 只能在 ${SUPPORTED_PLATFORM} ${SUPPORTED_ARCH} 上运行，当前 ${process.platform} ${process.arch}`,
    );
    return EXIT.UNSUPPORTED_PLATFORM;
  }
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const plan = slimPlan(repoRoot);
  for (const { name, targetDir, rules } of plan.omit) {
    for (const rule of rules) log(`${name} 去掉：${rule.what}`);
    let removed;
    try {
      removed = omitFiles(name, targetDir, rules);
    } catch (err) {
      if (err instanceof PrepareError) throw new SlimError(err.message);
      throw err;
    }
    for (const relPath of removed) log(`  已删：${name}/${relPath}`);
  }
  for (const file of plan.strip) strip(file);
  for (const smoke of plan.smoke) {
    const result = spawnSync(smoke.command, smoke.args, {
      encoding: "utf-8",
      env: { ...process.env, ...smoke.env },
      timeout: PROBE_TIMEOUT_MS,
    });
    const problem = smokeProblem(smoke, result);
    if (problem) throw new SlimError(problem);
    log(`冒烟通过：${smoke.label}`);
  }
  return EXIT.OK;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (err) {
    if (!(err instanceof SlimError)) throw err;
    console.error(`${LOG_PREFIX} 失败：${err.message}`);
    process.exitCode = EXIT.FAILED;
  }
}
