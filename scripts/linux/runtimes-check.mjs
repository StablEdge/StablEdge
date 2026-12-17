/**
 * 解压之后的步骤：给内置 Python 装 Office / PDF 库、把 pip 脚本首行改成可重定位、自检。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { MAX_GLIBC_VERSION } from "./package-constants.mjs";
import { glibcProblems, lockProblems, parseLock } from "./python-libs-core.mjs";
import {
  EXIT,
  NODE_BIN_DIR,
  NODE_EXE,
  NPM_SCRIPT,
  NPX_SCRIPT,
  PIP_INSTALL_FLAGS,
  PIP_LOCK_FLAGS,
  PIP_MODULE_INSTALL,
  PIP_REQUIREMENT_FLAG,
  PIP_TIMEOUT_MS,
  PROBE_TIMEOUT_MS,
  PYTHON_ALIAS,
  PYTHON_BIN_DIR,
  PYTHON_EXE,
  PYTHON_ISOLATION_ENV,
  PYTHON_LIBS_LOCK_NAME,
  PYTHON_LICENSE_FILE,
  RG_EXE,
  RUNTIME,
} from "./runtimes-constants.mjs";
import { PrepareError, formatMiB, versionOutputMatches } from "./runtimes-core.mjs";
import { dirSize, log, relocateScripts, runProbe } from "./runtimes-io.mjs";
import { stillPresent } from "./runtimes-omit.mjs";
import { loadPythonLibsPlan, versionProblems } from "./skill-python-deps.mjs";

const VERSION_FLAG = "--version";
const PYTHON_INLINE_FLAG = "-c";
const SIZE_LABEL = "size";
const OMITTED_LABEL = "该去掉的文件";
const STATUS_TEXT = { true: "OK", false: "FAIL" };

export function pythonExePath(pythonDir) {
  return path.join(pythonDir, PYTHON_BIN_DIR, PYTHON_EXE);
}

export const PYTHON_LIBS_LOCK_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  PYTHON_LIBS_LOCK_NAME,
);

/**
 * 装什么、装哪个版本、哪个文件全由锁清单决定，这里不列库名：两次打包装出来的库才会一样。
 * pip 的源、代理、信任主机全部沿用调用者的 PIP_* 环境变量，这里不写任何镜像。
 */
export function pipInstallArgs(lockPath = PYTHON_LIBS_LOCK_PATH) {
  return [
    ...PIP_MODULE_INSTALL,
    ...PIP_INSTALL_FLAGS,
    ...PIP_LOCK_FLAGS,
    PIP_REQUIREMENT_FLAG,
    lockPath,
  ];
}

/**
 * 下载前先看锁清单：读不了、格式不对、漏了名单里的库，都在这里停，不等到 pip 装到一半。
 * 挑中的文件要求的 glibc 高于支持的最老系统也在这里停：那样的库在构建机上装得上，
 * 到了用户的老系统上一导入就报错。
 * 名单和版本跟着内置技能的依赖声明走（skill-python-deps.mjs）：技能加了库、改了钉的版本而锁清单
 * 没重新生成，也在这里停，不让包里装着和声明不一样的版本。plan 只给单测换。
 */
export function checkPythonLibsLock(lockPath = PYTHON_LIBS_LOCK_PATH, plan = undefined) {
  let problems;
  try {
    const { libs, pins } = plan ?? loadPythonLibsPlan();
    const entries = parseLock(fs.readFileSync(lockPath, "utf-8"));
    problems = [
      ...lockProblems(
        entries,
        libs.map((lib) => lib.pip),
      ),
      ...versionProblems(entries, pins),
      ...glibcProblems(entries, MAX_GLIBC_VERSION),
    ];
  } catch (err) {
    problems = [err?.message ?? String(err)];
  }
  if (problems.length > 0) {
    throw new PrepareError(
      EXIT.LOCK_INVALID,
      `预装库锁清单 ${lockPath} 不能用：${problems.join("；")}。用 lock-python-libs.mjs 重新生成`,
    );
  }
}

function pythonEnv() {
  return { ...process.env, ...PYTHON_ISOLATION_ENV };
}

export function installPythonLibs(pythonDir, spawn = spawnSync) {
  const python = pythonExePath(pythonDir);
  log(`python: ${python} ${pipInstallArgs().join(" ")}`);
  const result = spawn(python, pipInstallArgs(), {
    stdio: "inherit",
    env: pythonEnv(),
    timeout: PIP_TIMEOUT_MS,
  });
  if (result.error || result.status !== 0) {
    const reason = result.error ? result.error.message : `exit=${result.status}`;
    throw new PrepareError(
      EXIT.PIP_FAILED,
      `pip 安装失败（${reason}）；检查 PIP_INDEX_URL 等源设置，哈希对不上时看源里的文件是不是被换过`,
    );
  }
}

/** 同时认 resolve 与 realpath 两种写法：资源目录经过符号链接时 pip 写的是哪种不确定。 */
export function relocatePythonScripts(pythonDir) {
  const prefixes = [...new Set([path.resolve(pythonDir), fs.realpathSync(pythonDir)])];
  const { rewritten, leftover } = relocateScripts(path.join(pythonDir, PYTHON_BIN_DIR), prefixes);
  for (const file of rewritten) log(`python: 首行已改为可重定位 ${file}`);
  if (leftover.length > 0) {
    throw new PrepareError(
      EXIT.RELOCATE_FAILED,
      `以下脚本首行仍写死安装路径且无法自动改写：${leftover.join(", ")}`,
    );
  }
  return rewritten;
}

function versionCheck(label, command, args, version) {
  const probe = runProbe(command, args, { env: pythonEnv(), timeout: PROBE_TIMEOUT_MS });
  const ok = probe.ok && versionOutputMatches(probe.output, version);
  const detail = ok ? probe.output : `期望版本 ${version}，实际：${probe.output}`;
  return { label, ok, detail };
}

function pythonChecks(step) {
  const python = pythonExePath(step.targetDir);
  const alias = path.join(step.targetDir, PYTHON_BIN_DIR, PYTHON_ALIAS);
  const results = [
    versionCheck(`${PYTHON_EXE} ${VERSION_FLAG}`, python, [VERSION_FLAG], step.version),
    versionCheck(`${PYTHON_ALIAS} ${VERSION_FLAG}`, alias, [VERSION_FLAG], step.version),
  ];
  // 锁清单在解压前已经按同一份声明核过，这里读不出来的情形到不了这一步。
  for (const lib of loadPythonLibsPlan().libs) {
    for (const module of lib.modules) {
      const probe = runProbe(python, [PYTHON_INLINE_FLAG, `import ${module}`], {
        env: pythonEnv(),
        timeout: PROBE_TIMEOUT_MS,
      });
      results.push({
        label: `import ${module}`,
        ok: probe.ok,
        detail: probe.ok ? lib.pip : probe.output,
      });
    }
  }
  const licensePath = path.join(step.targetDir, PYTHON_LICENSE_FILE);
  const licenseSize = fs.existsSync(licensePath) ? fs.statSync(licensePath).size : 0;
  results.push({
    label: `许可文件 ${PYTHON_LICENSE_FILE}`,
    ok: licenseSize > 0,
    detail: licenseSize > 0 ? `${licenseSize} 字节` : "不在或为空（发版检查的第三方许可一项会拦）",
  });
  return results;
}

function nodeChecks(step) {
  const binDir = path.join(step.targetDir, NODE_BIN_DIR);
  const node = path.join(binDir, NODE_EXE);
  // npm、npx 已换成启动脚本（用同目录的 node），直接执行就是包装到用户机器后的调用方式。
  const launcherChecks = [NPM_SCRIPT, NPX_SCRIPT].map((name) => {
    const probe = runProbe(path.join(binDir, name), [VERSION_FLAG], {
      env: process.env,
      timeout: PROBE_TIMEOUT_MS,
    });
    return { label: `${name} ${VERSION_FLAG}`, ok: probe.ok, detail: probe.output };
  });
  return [
    versionCheck(`${NODE_EXE} ${VERSION_FLAG}`, node, [VERSION_FLAG], step.version),
    ...launcherChecks,
  ];
}

function ripgrepChecks(step) {
  const rg = path.join(step.targetDir, RG_EXE);
  return [versionCheck(`${RG_EXE} ${VERSION_FLAG}`, rg, [VERSION_FLAG], step.version)];
}

const CHECKS_BY_RUNTIME = {
  [RUNTIME.PYTHON]: pythonChecks,
  [RUNTIME.NODE]: nodeChecks,
  [RUNTIME.RIPGREP]: ripgrepChecks,
};

/** 逐项打印自检结果；返回是否全部通过。 */
export function selfCheck(plan) {
  let allOk = true;
  for (const step of plan) {
    const results = CHECKS_BY_RUNTIME[step.name](step);
    const present = stillPresent(step.name, step.targetDir);
    results.push({
      label: OMITTED_LABEL,
      ok: present.length === 0,
      detail: present.length === 0 ? "都不在" : `还在：${present.join("、")}`,
    });
    results.push({ label: SIZE_LABEL, ok: true, detail: formatMiB(dirSize(step.targetDir)) });
    for (const { label, ok, detail } of results) {
      allOk &&= ok;
      log(`自检 ${step.name} · ${label}: ${STATUS_TEXT[ok]} · ${detail}`);
    }
  }
  return allOk;
}
