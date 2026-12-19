#!/usr/bin/env node
/**
 * 冻结辅助程序时 pip 的约束清单（scripts/linux/sidecar-build.constraints.txt）：对照和重写。
 * 为什么要有这份清单、怎样算失败，见 sidecar-constraints-core.mjs。
 *
 *   node scripts/linux/sidecar-constraints.mjs --check [--python <构建虚拟环境的 python>]
 *   node scripts/linux/sidecar-constraints.mjs --write [--python <构建虚拟环境的 python>]
 *
 * --check  用 pip list 取构建虚拟环境（python/build_venv，python/build.py 建的）里实际装的，和约束逐项对，
 *          结果一行行打出来。版本和约束不同算失败；装了但约束里没有的、约束里有但没装的只列出来。
 *          环境里有 STABLEDGE_LINUX_SIDECAR_DEPS=float（放开）时，差异照样列，都不算失败。
 *          出包时不用单独跑：build-packages.mjs 冻结完辅助程序就调这里的 checkSidecarDeps 做同一件事。
 * --write  按实际装的重写清单部分：名字按 pip 的规则归一、按名字排序，同一套版本写两次逐字节相同。
 *          文件头原样留着，其中「取自」「更新」两行要人改。注释只能写在文件头：清单中间有注释或空行时，
 *          两种用法都报错并指出是第几行，不会在重写时悄悄丢掉。
 *
 * 每个版本开头放开一次怎么做、正式出包前要看什么，见 docs/更新服务器上传说明-Linux.md 第 3 节。
 *
 * 退出码：0 一致，或只有不算失败的差异；1 版本和约束不同，或约束文件、pip 的结果读不了；2 参数错误。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { MH_PACKAGE } from "../me-mh-bundle.mjs";
import { BUILD_VENV_PYTHON, NO_BYTECODE_ENV } from "./build-packages-core.mjs";
import { CURRENT_PRODUCT } from "./linux-product.mjs";
import { CHECK_EXIT } from "./package-constants.mjs";
import { PROBE_TIMEOUT_MS, PYTHON_ISOLATION_ENV } from "./runtimes-constants.mjs";
import {
  CONSTRAINTS_OPTION,
  FLOAT_NOTICE,
  compareDeps,
  comparisonFails,
  comparisonLines,
  constraintsPath,
  installedFromPipList,
  parseConstraints,
  renderConstraints,
  resolveDepsMode,
  setAsideBundled,
  setAsideLine,
} from "./sidecar-constraints-core.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const LOG_PREFIX = "[sidecar-constraints]";
const OPTION = CONSTRAINTS_OPTION;
const USAGE = `用法：node scripts/linux/sidecar-constraints.mjs --${OPTION.CHECK} | --${OPTION.WRITE} [--${OPTION.PYTHON} <python>]`;
const EXIT = { ...CHECK_EXIT };
/** 对照、重写的是这个产品形态的那份（STABLEDGE_LINUX_PRODUCT，和出包时一样）。 */
const CONSTRAINTS_FILE = CURRENT_PRODUCT.sidecarConstraints;
/** 带本地模型组件的形态，组件自己的 wheel 不归约束管（setAsideBundled）。 */
const BUNDLED_DISTS = CURRENT_PRODUCT.mhBundle ? [MH_PACKAGE] : [];
const PIP_LIST_ARGS = ["-m", "pip", "list", "--format=json", "--disable-pip-version-check"];

export class ConstraintsError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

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
        [OPTION.CHECK]: { type: "boolean", default: false },
        [OPTION.WRITE]: { type: "boolean", default: false },
        [OPTION.PYTHON]: { type: "string" },
        [OPTION.HELP]: { type: "boolean", default: false },
      },
    }));
  } catch (err) {
    throw new ConstraintsError(EXIT.USAGE, err.message);
  }
  const modes = [OPTION.CHECK, OPTION.WRITE].filter((name) => values[name]);
  if (!values[OPTION.HELP] && modes.length !== 1) {
    const message = `--${OPTION.CHECK} 和 --${OPTION.WRITE} 要给一个，也只能给一个`;
    throw new ConstraintsError(EXIT.USAGE, message);
  }
  const python = values[OPTION.PYTHON];
  return {
    help: values[OPTION.HELP],
    mode: modes[0],
    python: python ? path.resolve(python) : path.join(REPO_ROOT, ...BUILD_VENV_PYTHON),
  };
}

function readText(file) {
  try {
    return fs.readFileSync(file, "utf-8");
  } catch (err) {
    throw new ConstraintsError(EXIT.FAILED, `读不到约束文件 ${file}：${err.message}`);
  }
}

function parseText(text) {
  try {
    return parseConstraints(text);
  } catch (err) {
    throw new ConstraintsError(EXIT.FAILED, err.message);
  }
}

/**
 * 构建虚拟环境里实际装了什么，另有把关的组件拿出来（{ kept, setAside }）。只取标准输出：pip 的提醒走标准错误，混进来就不是合法的 JSON 了。
 * 不许写字节码缓存：虚拟环境的解释器就是内置 Python，标准库的缓存会写进整个进包的那个目录。
 */
function readInstalled(python) {
  const result = spawnSync(python, PIP_LIST_ARGS, {
    encoding: "utf-8",
    env: { ...process.env, ...PYTHON_ISOLATION_ENV, ...NO_BYTECODE_ENV },
    timeout: PROBE_TIMEOUT_MS,
  });
  if (result.error || result.status !== 0) {
    const reason = result.error ? result.error.message : `退出码 ${result.status}`;
    const detail = (result.stderr ?? "").trim() || "pip 没有给出别的说明";
    const message = `${python} ${PIP_LIST_ARGS.join(" ")} 失败（${reason}）：${detail}`;
    throw new ConstraintsError(EXIT.FAILED, message);
  }
  try {
    return setAsideBundled(installedFromPipList(JSON.parse(result.stdout)), BUNDLED_DISTS);
  } catch (err) {
    throw new ConstraintsError(EXIT.FAILED, `pip list 的结果读不懂：${err.message}`);
  }
}

/**
 * 实际装的和约束对一遍，用 log 把结果一行行打出来，返回 { failed, diff }：算不算失败，和分三类的差异
 * （出包最后要用它再报一句约束外的个数）。约束文件或 pip 的结果读不了时抛 ConstraintsError。
 * python 不给就用 repoRoot 下 python/build.py 建的那个虚拟环境；file 不给就是当前产品形态的约束清单。
 */
export function checkSidecarDeps({
  repoRoot,
  python,
  float,
  log: report,
  file = CONSTRAINTS_FILE,
}) {
  const { entries } = parseText(readText(constraintsPath(repoRoot, file)));
  const { kept: installed, setAside } = readInstalled(
    python ?? path.join(repoRoot, ...BUILD_VENV_PYTHON),
  );
  const diff = compareDeps(installed, entries);
  for (const line of comparisonLines(diff, installed.length)) report(line);
  const aside = setAsideLine(setAside);
  if (aside) report(aside);
  if (float) report(`${FLOAT_NOTICE}：上面列的差异不算失败`);
  return { failed: comparisonFails(diff, float), diff };
}

function writeConstraints(python) {
  const file = constraintsPath(REPO_ROOT, CONSTRAINTS_FILE);
  const before = readText(file);
  const { header } = parseText(before);
  const { kept: installed, setAside } = readInstalled(python);
  const aside = setAsideLine(setAside);
  if (aside) log(`${aside}（不写进清单）`);
  const after = renderConstraints(header, installed);
  if (after === before) {
    log(`${CONSTRAINTS_FILE} 不用改：实际装的 ${installed.length} 项和它写的一样`);
    return;
  }
  fs.writeFileSync(file, after);
  log(`重写了 ${CONSTRAINTS_FILE}：${installed.length} 项`);
  log("文件头没有动，其中「取自」「更新」两行要人改");
}

function main(argv) {
  const cli = parseCli(argv);
  if (cli.help) {
    console.log(USAGE);
    return;
  }
  if (cli.mode === OPTION.WRITE) {
    writeConstraints(cli.python);
    return;
  }
  const mode = resolveDepsMode(process.env);
  if (mode.note) log(mode.note);
  const { failed } = checkSidecarDeps({
    repoRoot: REPO_ROOT,
    python: cli.python,
    float: mode.float,
    log,
  });
  if (failed) throw new ConstraintsError(EXIT.FAILED, "实际装的版本和约束不同");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof ConstraintsError)) throw err;
    console.error(`${LOG_PREFIX} 失败：${err.message}`);
    if (err.code === EXIT.USAGE) console.error(USAGE);
    process.exitCode = err.code;
  }
}
