#!/usr/bin/env node
/**
 * 生成内置 Python 预装库的锁清单 scripts/linux/python-libs.lock.txt。
 *
 *   node scripts/linux/lock-python-libs.mjs --python <python3 路径> [--output <文件>]
 *
 * 让 pip 只解析、不安装，把它为这台机器挑中的每个文件的名字、版本、sha256 写成 requirements
 * 格式。顶层库的名单是 scripts/check-python-office-libs.mjs 那几个库，加各内置技能目录的
 * requirements.txt 声明的；技能声明和约束文件钉了版本的照钉的解，没钉的取当时的最新版（读法见
 * skill-python-deps.mjs）。名单或钉的版本变了就重新生成一遍，生成后看 diff。要联网；pip 的源沿用
 * 调用者的 PIP_* 环境变量。
 *
 * 每个包只记 pip 挑中的那一个文件，而 pip 会按当前系统的 glibc 挑能用的最新一档。所以必须在
 * 支持的最老系统上生成（glibc 不高于 package-constants.mjs 的 MAX_GLIBC_VERSION，更高时本脚本
 * 拒绝运行），在更新的系统上生成会挑到老系统装不了的文件。具体步骤写在生成出来的清单文件头。
 *
 * 退出码：0 成功，1 未预期异常，2 参数错误，3 不是 Linux 或 glibc 太新，4 解析结果不完整，
 * 9 pip 失败。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { MAX_GLIBC_VERSION } from "./package-constants.mjs";
import { compareDotted } from "./package-elf.mjs";
import { entriesFromReport, glibcProblems, lockProblems, renderLock } from "./python-libs-core.mjs";
import {
  EXIT,
  PIP_INSTALL_FLAGS,
  PIP_MODULE_INSTALL,
  PIP_REPORT_FLAG,
  PIP_RESOLVE_FLAGS,
  PIP_TIMEOUT_MS,
  PROBE_TIMEOUT_MS,
  PYTHON_ISOLATION_ENV,
  PYTHON_LIBS_LOCK_NAME,
} from "./runtimes-constants.mjs";
import { PrepareError, assertSupportedPlatform } from "./runtimes-core.mjs";
import { runProbe } from "./runtimes-io.mjs";
import {
  PIP_CONSTRAINT_FLAG,
  SKILL_CONSTRAINTS_REL,
  loadPythonLibsPlan,
  requirementSpecs,
  versionProblems,
} from "./skill-python-deps.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOG_PREFIX = "[lock-python-libs]";
const OPTION = { PYTHON: "python", OUTPUT: "output", HELP: "help" };
const USAGE = `用法：node scripts/linux/lock-python-libs.mjs --${OPTION.PYTHON} <python3 路径> [--${OPTION.OUTPUT} <文件>]`;
const TEMP_PREFIX = "stabledge-lock-python-libs-";
const REPORT_NAME = "report.json";
const ENV_PROBE = [
  "import json, platform",
  'print(json.dumps({"python": platform.python_version(), "libc": platform.libc_ver()[0],',
  ' "libcVersion": platform.libc_ver()[1], "machine": platform.machine()}))',
].join("\n");
const GLIBC = "glibc";

function log(message) {
  console.log(`${LOG_PREFIX} ${message}`);
}

function parseCli(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        [OPTION.PYTHON]: { type: "string" },
        [OPTION.OUTPUT]: { type: "string" },
        [OPTION.HELP]: { type: "boolean", default: false },
      },
    }));
  } catch (err) {
    throw new PrepareError(EXIT.USAGE, err instanceof Error ? err.message : String(err));
  }
  if (!values[OPTION.HELP] && !values[OPTION.PYTHON]) {
    throw new PrepareError(EXIT.USAGE, `缺 --${OPTION.PYTHON}`);
  }
  return {
    help: values[OPTION.HELP],
    python: values[OPTION.PYTHON],
    output: path.resolve(values[OPTION.OUTPUT] ?? path.join(HERE, PYTHON_LIBS_LOCK_NAME)),
  };
}

function pythonEnv() {
  return { ...process.env, ...PYTHON_ISOLATION_ENV };
}

/** 解释器的版本、架构和它看到的 glibc；glibc 高于上限时拒绝，理由见文件头。 */
function probeEnvironment(python) {
  const probe = runProbe(python, ["-c", ENV_PROBE], {
    env: pythonEnv(),
    timeout: PROBE_TIMEOUT_MS,
  });
  if (!probe.ok) throw new PrepareError(EXIT.UNEXPECTED, `${python} 跑不起来：${probe.output}`);
  const found = JSON.parse(probe.output);
  if (found.libc !== GLIBC || compareDotted(found.libcVersion, MAX_GLIBC_VERSION) > 0) {
    throw new PrepareError(
      EXIT.UNSUPPORTED_PLATFORM,
      `这台机器是 ${found.libc || "未知 C 库"} ${found.libcVersion}，要在 ${GLIBC} 不高于 ${MAX_GLIBC_VERSION} 的系统上生成`,
    );
  }
  return found;
}

function loadPlan() {
  try {
    return loadPythonLibsPlan();
  } catch (err) {
    throw new PrepareError(EXIT.LOCK_INVALID, err.message);
  }
}

function resolveWithPip(python, reportPath, plan) {
  const args = [
    ...PIP_MODULE_INSTALL,
    ...PIP_INSTALL_FLAGS,
    ...PIP_RESOLVE_FLAGS,
    PIP_REPORT_FLAG,
    reportPath,
    ...(plan.constraintsPath ? [PIP_CONSTRAINT_FLAG, plan.constraintsPath] : []),
    ...requirementSpecs(plan.libs, plan.pins),
  ];
  log(`${python} ${args.join(" ")}`);
  const result = spawnSync(python, args, {
    stdio: "inherit",
    env: pythonEnv(),
    timeout: PIP_TIMEOUT_MS,
  });
  if (result.error || result.status !== 0) {
    const reason = result.error ? result.error.message : `exit=${result.status}`;
    throw new PrepareError(
      EXIT.PIP_FAILED,
      `pip 解析失败（${reason}）；检查 PIP_INDEX_URL 等源设置`,
    );
  }
  return JSON.parse(fs.readFileSync(reportPath, "utf-8"));
}

function headerLines(environment, pipVersion) {
  return [
    "内置 Python 预装库的锁清单，由 scripts/linux/lock-python-libs.mjs 生成，不要手改。",
    "scripts/linux/prepare-runtimes.mjs 用 pip install --require-hashes 按它安装：清单里没有的包、",
    "哈希对不上的文件都装不上。顶层库的名单是 scripts/check-python-office-libs.mjs 那几个库，加各内置",
    `技能目录 requirements.txt 声明的；版本以技能声明和 ${SKILL_CONSTRAINTS_REL} 钉的为准。`,
    "",
    "重新生成（名单增减、钉的版本变了之后都要做；没钉版本的库取当时的最新版，生成后看 diff）：",
    "  1. 把 runtimes.lock.json 里那份 Python 包解到一个临时目录：",
    "       tar -xzf <下载好的包> --strip-components=1 -C <临时目录>",
    `  2. 在支持的最老系统里执行（${GLIBC} 不高于 ${MAX_GLIBC_VERSION}，比如 Ubuntu 22.04 容器；`,
    "     容器里没有 node 时用 src-tauri/resources/node/bin/node）：",
    "       node scripts/linux/lock-python-libs.mjs --python <临时目录>/bin/python3",
    "  3. 重新准备运行时、打包，跑一遍包检查。",
    "",
    `生成环境：Python ${environment.python} · pip ${pipVersion} · ${GLIBC} ${environment.libcVersion} · ${environment.machine}`,
  ];
}

function main(argv) {
  const cli = parseCli(argv);
  if (cli.help) {
    console.log(USAGE);
    return;
  }
  assertSupportedPlatform(process.platform);
  const plan = loadPlan();
  const environment = probeEnvironment(cli.python);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), TEMP_PREFIX));
  let report;
  try {
    report = resolveWithPip(cli.python, path.join(tempDir, REPORT_NAME), plan);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
  const topLevel = plan.libs.map((lib) => lib.pip);
  let entries;
  try {
    entries = entriesFromReport(report);
  } catch (err) {
    throw new PrepareError(EXIT.LOCK_INVALID, err.message);
  }
  const problems = [
    ...lockProblems(entries, topLevel),
    ...versionProblems(entries, plan.pins),
    ...glibcProblems(entries, MAX_GLIBC_VERSION),
  ];
  if (problems.length > 0) {
    throw new PrepareError(EXIT.LOCK_INVALID, `解析结果不完整：${problems.join("；")}`);
  }
  const header = headerLines(environment, report.pip_version);
  fs.writeFileSync(cli.output, renderLock(header, entries, topLevel));
  log(`写好 ${cli.output}：${entries.length} 个包（顶层 ${topLevel.length} 个）`);
}

try {
  main(process.argv.slice(2));
} catch (err) {
  if (!(err instanceof PrepareError)) throw err;
  console.error(`${LOG_PREFIX} 失败：${err.message}`);
  if (err.code === EXIT.USAGE) console.error(USAGE);
  process.exitCode = err.code;
}
