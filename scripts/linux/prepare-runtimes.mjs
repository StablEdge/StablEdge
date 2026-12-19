#!/usr/bin/env node
/**
 * Linux 打包前准备内置运行时：按同目录 runtimes.lock.json 下载 Python（python-build-standalone
 * install_only_stripped，上游已去掉调试信息）、Node（官方 linux tar.xz）、ripgrep（官方 musl
 * 静态包），校验 sha256 后用系统 tar 解压进资源目录，再给内置 Python 预装发版检查要求的几个库和各内置
 * 技能声明的 Python 依赖（名单和钉的版本怎么来见 skill-python-deps.mjs；装哪个文件、哈希是多少锁在
 * 同目录的 python-libs.lock.txt，用 lock-python-libs.mjs 生成）。只在 Linux 上运行。
 *
 * 打包工具不保留符号链接、一律换成目标文件的副本，所以最后按 runtimes-constants.mjs 的
 * LINK_RULES 把解压出来的链接处理掉（见 runtimes-links.mjs）：python3 变成真正的程序，
 * python、npm、npx 换成启动脚本，只在编译时用得上的链接删掉。
 *
 * 再按 OMIT_RULES 去掉点了名的文件（见 runtimes-omit.mjs）。现在只有 Python 的 _crypt 扩展模块
 *（所以 Linux 版内置的 Python 不带 crypt 模块，import crypt 报 ImportError）。解释器的共享库
 * libpython3.x.so.1.0 和转给它的 libpython3.so 也不进包（瘦身-8），但这里不删：冻结辅助程序的
 * PyInstaller 要用它，由出包流程在冻结之后另删（slim-runtimes.mjs，表是 AFTER_FREEZE_OMIT_RULES）。
 *
 * 解压后把 Python 的许可文件从 lib/python<主.次>/LICENSE.txt 复制一份到资源目录根上
 *（见 runtimes-license.mjs）：发版检查 scripts/check-release-resources.mjs 要求它在根上，
 * 上游包根没有这份文件。Node 的 LICENSE 在上游包根，ripgrep 的三份按 members 解出，都不用挪。
 *
 * 放置布局（与 src-tauri/src/runtime_bin.rs 的非 Windows 分支一致）：
 *   <资源目录>/python/bin/python3（真程序）、bin/python（启动脚本）、bin/pip3
 *   <资源目录>/node/bin/node、bin/npm、bin/npx（后两个是启动脚本，用同目录的 node）
 *   <资源目录>/linux/ripgrep/rg（由 Linux 打包配置映射为包内 ripgrep/rg）
 *
 * 用法（在仓库根执行）：
 *   node scripts/linux/prepare-runtimes.mjs [--only python|node|ripgrep] [--dry-run]
 *        [--cache-dir <目录>] [--resources-dir <目录>]
 *   --only           只准备其中一样；缺省三样都准备
 *   --dry-run        只校验锁文件与目标目录并打印将执行的步骤；不下载、不写盘
 *   --cache-dir      下载缓存目录；已有同名文件且 sha256 对得上就不再下载。
 *                    缺省在系统临时目录下新建一个（不会自动清理）
 *   --resources-dir  资源目录，缺省 <仓库根>/src-tauri/resources；可指向临时目录先试跑
 *
 * 环境变量：
 *   STABLEDGE_PYTHON_MIRROR   替换 python 的 defaultMirror
 *   STABLEDGE_NODE_MIRROR     替换 node 的 defaultMirror
 *   STABLEDGE_RIPGREP_MIRROR  替换 ripgrep 的 defaultMirror
 *     下载地址 = <镜像前缀>/<pathTemplate>，前缀末尾的 / 会被去掉。
 *   PIP_INDEX_URL / PIP_EXTRA_INDEX_URL / PIP_TRUSTED_HOST 等 pip 自身变量原样传给 pip。
 *     换源不影响装出来的东西：文件的哈希和锁清单对不上就装不上。
 *
 * 退出码：
 *   0 成功          1 未预期异常      2 参数错误        3 平台或架构不支持
 *   4 锁文件或预装库锁清单不完整  5 目标目录非空    6 下载失败        7 sha256 不符
 *   8 解压失败      9 pip 安装失败    10 首行改写失败   11 自检失败
 *   12 符号链接处理失败（有链接没有对应规则，或不符合规则的前提）
 *   13 去除清单和解出来的目录对不上（该去掉的文件没找到、找到好几个，或去掉后目录会变空）
 *   14 许可文件没放好（上游包里没有、是空的，或目标位置已有文件）
 *
 * 目标目录除 README.md 外必须为空：脚本不删除、不覆盖运行前已有的文件，重跑前由操作者自己清空。
 * 本次解压出来的符号链接会按规则删掉或换掉，去除清单点名的文件会删掉。最后把目标目录里「同组可写、其他人可写」的权限位去掉
 *（见 runtimes-modes.mjs），目标目录里那份 README.md 的权限也在其中。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  EXIT,
  LOCK_FILE_NAME,
  LOG_PREFIX,
  MIRROR_ENV,
  OMIT_RULES,
  PYTHON_BIN_DIR,
  RESOURCES_REL,
  RUNTIME,
  TAR_COMMAND,
  TEMP_CACHE_PREFIX,
} from "./runtimes-constants.mjs";
import {
  PrepareError,
  assertSupportedPlatform,
  buildPlan,
  parseCliArgs,
  resolveArchKey,
  targetDirFor,
  validateLock,
} from "./runtimes-core.mjs";
import { extractArchive, fetchArchive, inspectTargetDir, log } from "./runtimes-io.mjs";
import { placeLicenseFiles } from "./runtimes-license.mjs";
import { fixLinks } from "./runtimes-links.mjs";
import { dropSharedWrite } from "./runtimes-modes.mjs";
import { omitFiles } from "./runtimes-omit.mjs";
import {
  checkPythonLibsLock,
  installPythonLibs,
  pipInstallArgs,
  pythonExePath,
  relocatePythonScripts,
  selfCheck,
} from "./runtimes-check.mjs";

export {
  PrepareError,
  assertSupportedPlatform,
  blockingEntries,
  buildPlan,
  buildTarArgs,
  fillTemplate,
  formatMiB,
  parseCliArgs,
  pythonLicenseSegments,
  relocateShebang,
  resolveArchKey,
  resolveDownload,
  scriptPointsInto,
  sha256Matches,
  shebangPointsInto,
  validateLock,
  versionOutputMatches,
} from "./runtimes-core.mjs";
export { dirSize, inspectTargetDir, relocateScripts, sha256File } from "./runtimes-io.mjs";
export { placeLicenseFiles } from "./runtimes-license.mjs";
export { pipInstallArgs } from "./runtimes-check.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..", "..");
export const LOCK_PATH = path.join(SCRIPT_DIR, LOCK_FILE_NAME);

const USAGE = [
  "用法：node scripts/linux/prepare-runtimes.mjs [--only python|node|ripgrep] [--dry-run]",
  "      [--cache-dir <目录>] [--resources-dir <目录>]",
  "详见脚本文件顶部注释（环境变量、退出码）。",
].join("\n");
const DRY_RUN_CACHE_HINT = `<系统临时目录>/${TEMP_CACHE_PREFIX}*`;
const LIST_INDENT = "\n  ";

export function loadLock(lockPath = LOCK_PATH) {
  try {
    return JSON.parse(fs.readFileSync(lockPath, "utf-8"));
  } catch (err) {
    throw new PrepareError(EXIT.LOCK_INVALID, `无法读取锁文件 ${lockPath}：${err?.message ?? err}`);
  }
}

/** 下载前一次查完会挡住整次运行的问题，免得下了一半才发现锁文件没填或目录不空。 */
export function preflight(lock, { runtimes, arch, resourcesDir, lockPath = LOCK_PATH }) {
  const problems = validateLock(lock, { runtimes, arch });
  if (problems.length > 0) {
    throw new PrepareError(
      EXIT.LOCK_INVALID,
      `锁文件 ${lockPath} 以下字段为空或不合法，请对照上游发布的校验文件填写：` +
        `${LIST_INDENT}${problems.join(LIST_INDENT)}`,
    );
  }
  if (runtimes.includes(RUNTIME.PYTHON)) checkPythonLibsLock();
  const blocked = runtimes.flatMap((name) => {
    const dir = targetDirFor(resourcesDir, name);
    return inspectTargetDir(dir).map((entry) => path.join(dir, entry));
  });
  if (blocked.length > 0) {
    throw new PrepareError(
      EXIT.TARGET_NOT_EMPTY,
      `目标目录除 README.md 外必须为空；脚本不删除也不覆盖已有文件，请自行清空后重跑：` +
        `${LIST_INDENT}${blocked.join(LIST_INDENT)}`,
    );
  }
}

function describePlan(plan, cacheLabel) {
  log(`缓存目录：${cacheLabel}`);
  for (const step of plan) {
    const { download } = step;
    const source = download.overridden ? `镜像 ${download.mirrorEnv}` : "默认地址";
    log(`${step.name} ${step.version}`);
    log(`  下载（${source}）：${download.url}`);
    log(`  归档：${step.archivePath}`);
    log(`  sha256：${download.sha256}`);
    log(`  解压：${TAR_COMMAND} ${step.tarArgs.join(" ")}`);
    if (step.licenseSegments) {
      log(`  许可文件：${step.licenseSegments.join("/")} 复制到资源目录根上`);
    }
    if (step.name === RUNTIME.PYTHON) {
      log(`  安装库：${pythonExePath(step.targetDir)} ${pipInstallArgs().join(" ")}`);
      log(`  改写 ${path.join(step.targetDir, PYTHON_BIN_DIR)} 下首行写死安装路径的脚本`);
    }
    log(`  处理符号链接：按 LINK_RULES 换成真文件、启动脚本或删掉`);
    for (const rule of OMIT_RULES[step.name]) log(`  去掉：${rule.what}`);
  }
  log(`最后自检：版本输出、启动脚本、6 个库导入、该去掉的文件不在、目录体积`);
}

async function prepareStep(step) {
  await fetchArchive(step);
  log(`${step.name}: 解压到 ${step.targetDir}`);
  extractArchive(step);
  for (const relPath of placeLicenseFiles(step)) {
    log(`${step.name}: 许可文件已放到资源目录根上 ${relPath}`);
  }
  if (step.name === RUNTIME.PYTHON) {
    installPythonLibs(step.targetDir);
    relocatePythonScripts(step.targetDir);
  }
  for (const [op, paths] of Object.entries(fixLinks(step.name, step.targetDir))) {
    if (paths.length > 0) log(`${step.name}: 符号链接 ${op} ${paths.length} 个`);
  }
  for (const relPath of omitFiles(step.name, step.targetDir)) {
    log(`${step.name}: 按去除清单删掉 ${relPath}`);
  }
  // 放在最后：pip 装的库、改写过的脚本、新生成的启动脚本都要过一遍。
  const tightened = dropSharedWrite(step.targetDir);
  if (tightened > 0) log(`${step.name}: 去掉同组、其他人可写权限 ${tightened} 个`);
}

function logMirrorEnv(env) {
  for (const [name, variable] of Object.entries(MIRROR_ENV)) {
    if (env[variable]) log(`${name}: 使用 ${variable}=${env[variable]}`);
  }
}

/**
 * 主流程；platform / arch / env / lockPath 可注入，供单测在非 Linux 机器上跑 dry-run。
 * 预期失败抛 PrepareError（带退出码），成功返回 EXIT.OK。
 */
export async function run(
  argv,
  {
    platform = process.platform,
    arch = process.arch,
    env = process.env,
    lockPath = LOCK_PATH,
  } = {},
) {
  const options = parseCliArgs(argv);
  if (options.help) {
    console.log(USAGE);
    return EXIT.OK;
  }
  assertSupportedPlatform(platform);
  const archKey = resolveArchKey(arch);
  const resourcesDir = path.resolve(options.resourcesDir ?? path.join(REPO_ROOT, ...RESOURCES_REL));
  const lock = loadLock(lockPath);
  preflight(lock, { runtimes: options.runtimes, arch: archKey, resourcesDir, lockPath });
  logMirrorEnv(env);

  let cacheDir;
  if (options.cacheDir) {
    cacheDir = path.resolve(options.cacheDir);
  } else if (options.dryRun) {
    cacheDir = DRY_RUN_CACHE_HINT;
  } else {
    cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), TEMP_CACHE_PREFIX));
  }
  const plan = buildPlan(lock, {
    runtimes: options.runtimes,
    arch: archKey,
    env,
    resourcesDir,
    cacheDir,
  });
  describePlan(plan, cacheDir);
  if (options.dryRun) {
    log("dry-run：未下载、未写盘");
    return EXIT.OK;
  }

  fs.mkdirSync(cacheDir, { recursive: true });
  for (const step of plan) {
    await prepareStep(step);
  }
  if (!selfCheck(plan)) {
    throw new PrepareError(EXIT.SELF_CHECK_FAILED, "自检未通过，见上方 FAIL 项");
  }
  log("全部完成");
  return EXIT.OK;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      if (err instanceof PrepareError) {
        console.error(`${LOG_PREFIX} 失败：${err.message}`);
        process.exitCode = err.code;
        return;
      }
      console.error(err);
      process.exitCode = EXIT.UNEXPECTED;
    },
  );
}
