#!/usr/bin/env node
/**
 * Linux 出包的一步：把内置 Python 的字节码缓存重编成按内容校验的那一种（为什么要这样、编成哪一种，
 * 见 package-bytecode.mjs）。
 *
 * 必须排在所有可能执行内置 Python 的出包步骤之后（build-packages-core.mjs 的 buildSteps）：装库的 pip
 * 会留下按时间校验的缓存，之后的步骤只要有谁不带「不写缓存」的开关执行了内置 Python，也会再写进去。
 *
 * 只重编该重编的：一个缓存已经是按内容校验的那一种、是这个版本的 Python 编的、头里记的校验值和现在的源文件
 * 对得上，就留着不动；其余的缓存（按时间校验的、对不上的、源文件已经没有的、不该编的目录里的）删掉，再用内置
 * Python 自己把缺缓存的源文件编出来。编完按包检查的同一套规则自查，不过就失败。
 * 为什么不全删重编：同一份源码副本上出第二次包时两千个缓存一个都没变，全删重编等于把它们原样再写一遍；在写盘
 * 限速的构建机上（11-24），这两千次小写排在大写后面，把整台机器的待写数据顶过了线。
 * 留下的缓存里记的源文件路径是当初编它时的路径；Python 引入模块时会换成实际的路径，不影响使用。
 *
 * 用法（在仓库根执行）：node scripts/linux/compile-bytecode.mjs [--resources-dir <目录>]
 *   --resources-dir  资源目录，缺省 <仓库根>/src-tauri/resources；可指向临时目录先试跑
 * 会删、会新建的只有 <资源目录>/python 下 __pycache__ 目录里的东西；另外把 lib/python<主.次> 里「同组可写、
 * 其他人可写」的权限位去掉。只在 Linux 上运行（要执行内置的 Python）。
 *
 * 退出码：0 成功，1 没编成或自查不过，2 参数错误，3 不是 Linux。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import {
  CACHE_DIR_NAME,
  COMPILED_DIR_NAME_PATTERN,
  COMPILED_DIR_PARENT,
  INVALIDATION_MODE,
  PYC_HEADER_BYTES,
  REQUIRED_PYC_FLAGS,
  bytecodeFailures,
  expectedCache,
} from "./package-bytecode.mjs";
import { pythonTree } from "./package-bytecode-io.mjs";
import { CHECK_EXIT } from "./package-constants.mjs";
import { CheckError } from "./package-io.mjs";
import {
  CLI_OPTION,
  PYTHON_BIN_DIR,
  PYTHON_EXE,
  PYTHON_ISOLATION_ENV,
  RESOURCES_REL,
  RUNTIME,
  SUPPORTED_PLATFORM,
  TARGET_REL,
} from "./runtimes-constants.mjs";
import { dropSharedWrite } from "./runtimes-modes.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const LOG_PREFIX = "[compile-bytecode]";
const USAGE = `用法：node scripts/linux/compile-bytecode.mjs [--${CLI_OPTION.RESOURCES_DIR} <目录>]`;
/** 两千个文件在构建机上几秒钟编完；到这个时间还没完就是卡住了。 */
const COMPILE_TIMEOUT_MS = 10 * 60 * 1000;
/** 问一遍「哪些缓存对得上」只读不写，读的是两千个源文件和各自缓存的开头十几个字节。 */
const MATCH_TIMEOUT_MS = 5 * 60 * 1000;
/** 对得上的行号一行一个，两千行也就一万来字节；给宽一些，超了就是输出不对。 */
const MATCH_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
/**
 * -q：只打编不过的文件。-i -：要编的文件一行一个从标准输入给（只编缺缓存的那些，不给目录）。
 * 不带 -f：要编的这些的旧缓存已经删了，没有可跳过的。
 * 不能靠 compileall 自己跳过没变的：它判断「不用重编」只认按时间校验的缓存头，按内容校验的回回重写。
 */
const COMPILEALL_ARGS = [
  "-m",
  "compileall",
  "-q",
  "--invalidation-mode",
  INVALIDATION_MODE,
  "-i",
  "-",
];
const LINE_SEPARATOR = "\n";
const PAIR_SEPARATOR = "\t";
/**
 * 交给内置 Python 执行：标准输入每行「源文件<制表符>缓存」（都是绝对路径），打出对得上的那些行的行号（从 0 数）。
 * 对得上 = 缓存开头的魔数是这个 Python 的（换过版本的不算），而且头里记的校验值等于现在这份源文件内容的校验值。
 * 校验值让 Python 自己算（importlib.util.source_hash）：算法和密钥跟着解释器版本走，不在这边另拄一份。
 * 路径按字节传、按字节开，不经解释器的文字编码。读不了的（文件没了、没权限）算对不上，由后面重编。
 */
const MATCH_SNIPPET = [
  "import importlib.util, sys",
  "magic = importlib.util.MAGIC_NUMBER",
  "matched = []",
  'for number, line in enumerate(sys.stdin.buffer.read().split(b"\\n")):',
  "    if not line:",
  "        continue",
  '    source, cache = line.split(b"\\t")',
  "    try:",
  '        with open(cache, "rb") as handle:',
  `            head = handle.read(${PYC_HEADER_BYTES})`,
  '        with open(source, "rb") as handle:',
  "            want = importlib.util.source_hash(handle.read())",
  "    except OSError:",
  "        continue",
  `    if head[:4] == magic and head[8:${PYC_HEADER_BYTES}] == want:`,
  "        matched.append(str(number))",
  'sys.stdout.write("\\n".join(matched))',
].join(LINE_SEPARATOR);
/**
 * 不看构建机用户自己装的库；编的这个进程自己引入模块时不另写缓存。compileall 要编的那些照写不误
 *（这个开关管的是引入模块时顺手写的缓存）；万一哪个版本变了，下面的自查会报「源文件没有缓存」。
 * PYTHONUTF8：compileall 从标准输入读文件名是按文字读的，构建容器里没设区域，不能让它按 ASCII 去解。
 */
const COMPILE_ENV = { ...PYTHON_ISOLATION_ENV, PYTHONDONTWRITEBYTECODE: "1", PYTHONUTF8: "1" };

function log(message) {
  console.log(`${LOG_PREFIX} ${message}`);
}

/** 要编的那个目录（绝对路径）。lib/ 下应当正好有一个 python<主.次>，没有或有好几个都不猜。 */
export function compiledDir(pythonDir) {
  const parent = path.join(pythonDir, COMPILED_DIR_PARENT);
  const names = fs.existsSync(parent)
    ? fs
        .readdirSync(parent, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && COMPILED_DIR_NAME_PATTERN.test(entry.name))
        .map((entry) => entry.name)
        .sort()
    : [];
  if (names.length !== 1) {
    const found = names.length === 0 ? "一个都没有" : `有 ${names.join("、")}`;
    throw new CheckError(
      CHECK_EXIT.FAILED,
      `${parent} 下应当正好有一个 python<主.次> 目录，现在${found}（内置 Python 没准备好？）`,
    );
  }
  return path.join(parent, names[0]);
}

function absolute(pythonDir, relPath) {
  return path.join(pythonDir, ...relPath.split(path.posix.sep));
}

/**
 * 一行一个地交给 Python 的路径：里面不能有分行、分段用的字符，两头也不能有空白（compileall 读进去会把两头的空白去掉，
 * 编的就不是这个文件了）。内置 Python 的目录里不该有这样的名字，有就停，不猜。
 */
export function listedPath(file) {
  if (/[\n\r\t]/.test(file) || file !== file.trim()) {
    throw new CheckError(
      CHECK_EXIT.FAILED,
      `路径里有换行、制表符，或者两头有空白，没法一行一个地交给 Python：${JSON.stringify(file)}`,
    );
  }
  return file;
}

/** 该编缓存的源文件和各自缓存该在的位置：cache 相对内置 Python 的目录，另外两个是核过写法的绝对路径。 */
function cachePairs(pythonDir, files) {
  return files.flatMap((source) => {
    const cache = expectedCache(source);
    if (cache === null) return [];
    return [
      {
        cache,
        sourceFile: listedPath(absolute(pythonDir, source)),
        cacheFile: listedPath(absolute(pythonDir, cache)),
      },
    ];
  });
}

/**
 * 现有的缓存里可以留着不动的那些（相对内置 Python 目录的路径）：已经是要的那一种，并且内置 Python 说它和源文件对得上。
 * 一个要的那一种都没有（头一回出包）就不起 Python。问不成、答的看不懂都失败，不当成「全都对不上」悄悄全重编。
 */
function matchingCaches(python, pairs, flags, spawn, env) {
  const candidates = pairs.filter(({ cache }) => flags.get(cache) === REQUIRED_PYC_FLAGS);
  if (candidates.length === 0) return new Set();
  const result = spawn(python, ["-c", MATCH_SNIPPET], {
    input: candidates
      .map(({ sourceFile, cacheFile }) => `${sourceFile}${PAIR_SEPARATOR}${cacheFile}`)
      .join(LINE_SEPARATOR),
    encoding: "utf-8",
    stdio: ["pipe", "pipe", "inherit"],
    env,
    timeout: MATCH_TIMEOUT_MS,
    maxBuffer: MATCH_MAX_OUTPUT_BYTES,
  });
  if (result.error || result.status !== 0) {
    const reason = result.error ? result.error.message : `退出码 ${result.status}`;
    throw new CheckError(
      CHECK_EXIT.FAILED,
      `问内置 Python「哪些缓存和源文件对得上」没问成（${reason}），什么都没删`,
    );
  }
  const kept = new Set();
  for (const line of String(result.stdout ?? "").split(LINE_SEPARATOR)) {
    if (line === "") continue;
    const pair = /^[0-9]+$/.test(line) ? candidates[Number(line)] : undefined;
    if (!pair) {
      throw new CheckError(
        CHECK_EXIT.FAILED,
        `内置 Python 答的不是 ${candidates.length} 以内的行号（${JSON.stringify(line.slice(0, 80))}），什么都没删`,
      );
    }
    kept.add(pair.cache);
  }
  return kept;
}

/**
 * 删掉 pythonDir 下所有 __pycache__ 目录里的东西，kept 里的缓存（相对 pythonDir、用 / 分隔）除外；删空了的 __pycache__
 * 目录也删。返回删了几个条目（目录自己不算）。不该编的目录（bin/ 等）里的缓存不会在 kept 里，照删。
 */
export function removeStaleCaches(pythonDir, kept = new Set()) {
  const dirs = fs
    .readdirSync(pythonDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name === CACHE_DIR_NAME)
    .map((entry) => path.join(entry.parentPath, entry.name));
  let removed = 0;
  for (const dir of dirs) {
    // __pycache__ 里又套了一个 __pycache__：外面那层已经把它当条目删了。
    if (!fs.existsSync(dir)) continue;
    let left = 0;
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name);
      const relative = path.relative(pythonDir, file).split(path.sep).join(path.posix.sep);
      if (kept.has(relative)) {
        left += 1;
        continue;
      }
      fs.rmSync(file, { recursive: true, force: true });
      removed += 1;
    }
    if (left === 0) fs.rmdirSync(dir);
  }
  return removed;
}

/**
 * 留下对得上的缓存、删掉其余的、把缺缓存的源文件编出来、自查。返回 { kept, removed, compiled }：
 * 留下没动的缓存数、删掉的条目数、这一次交给 compileall 编的源文件数。没有要编的就不起 compileall，一个文件也不写。
 * spawn 只在单测里换：不用真的 Python 也能验「留哪些、删哪些、编哪些，编完不合格就失败」。
 */
export function compileBytecode(pythonDir, spawn = spawnSync) {
  const python = path.join(pythonDir, PYTHON_BIN_DIR, PYTHON_EXE);
  // 先确认这真是内置 Python 的目录，再删东西：目录给错了不该把别处的 __pycache__ 删掉。
  if (!fs.existsSync(python)) {
    throw new CheckError(CHECK_EXIT.FAILED, `没有 ${python}：内置 Python 没准备好，或者目录给错了`);
  }
  const target = compiledDir(pythonDir);
  const before = pythonTree(pythonDir);
  const pairs = cachePairs(pythonDir, before.files);
  const env = { ...process.env, ...COMPILE_ENV };
  const kept = matchingCaches(python, pairs, before.flags, spawn, env);
  const removed = removeStaleCaches(pythonDir, kept);
  const stale = pairs.filter(({ cache }) => !kept.has(cache)).map(({ sourceFile }) => sourceFile);
  if (stale.length > 0) {
    log(`${python} ${COMPILEALL_ARGS.join(" ")}（从标准输入给 ${stale.length} 个源文件）`);
    const result = spawn(python, COMPILEALL_ARGS, {
      input: stale.join(LINE_SEPARATOR),
      stdio: ["pipe", "inherit", "inherit"],
      env,
      timeout: COMPILE_TIMEOUT_MS,
    });
    if (result.error || result.status !== 0) {
      const reason = result.error ? result.error.message : `退出码 ${result.status}`;
      throw new CheckError(
        CHECK_EXIT.FAILED,
        `compileall 失败（${reason}）：编不过的文件见上面的输出；这个目录里的源文件应当都编得过`,
      );
    }
  }
  // 新建的缓存目录和文件的权限跟着当时的 umask 走；和准备运行时的最后一步一样去掉「同组可写、其他人可写」，不靠调用方。
  // 只改带着这两位的条目，都没带时一个也不写。
  dropSharedWrite(target);
  const { files, flags } = pythonTree(pythonDir);
  const failures = bytecodeFailures(files, (cache) => flags.get(cache) ?? null);
  if (failures.length > 0) throw new CheckError(CHECK_EXIT.FAILED, failures.join("；"));
  return { kept: kept.size, removed, compiled: stale.length };
}

function parseCli(argv) {
  try {
    const { values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        [CLI_OPTION.RESOURCES_DIR]: { type: "string" },
        [CLI_OPTION.HELP]: { type: "boolean", default: false },
      },
    });
    return { help: values[CLI_OPTION.HELP], resourcesDir: values[CLI_OPTION.RESOURCES_DIR] };
  } catch (err) {
    throw new CheckError(CHECK_EXIT.USAGE, `${err.message}\n${USAGE}`);
  }
}

export function run(argv, platform = process.platform) {
  const options = parseCli(argv);
  if (options.help) {
    console.log(USAGE);
    return CHECK_EXIT.OK;
  }
  if (platform !== SUPPORTED_PLATFORM) {
    throw new CheckError(CHECK_EXIT.UNSUPPORTED_PLATFORM, `只能在 ${SUPPORTED_PLATFORM} 上运行`);
  }
  const resourcesDir = path.resolve(options.resourcesDir ?? path.join(REPO_ROOT, ...RESOURCES_REL));
  const pythonDir = path.join(resourcesDir, ...TARGET_REL[RUNTIME.PYTHON]);
  const { kept, removed, compiled } = compileBytecode(pythonDir);
  log(
    `和源文件对得上、留着没动的缓存 ${kept} 个，删掉旧的 ${removed} 个，新编 ${compiled} 个（${INVALIDATION_MODE}），自查通过`,
  );
  return CHECK_EXIT.OK;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof CheckError)) throw err;
    console.error(`${LOG_PREFIX} 失败：${err.message}`);
    process.exitCode = err.code;
  }
}
