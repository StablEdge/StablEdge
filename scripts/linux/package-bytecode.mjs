/**
 * check-package 的纯逻辑之六：内置 Python 的字节码缓存（.pyc）该是什么样。出包时编缓存的那一步
 * （compile-bytecode.mjs）编完也拿同一套规则自查。不碰文件系统、不起进程。
 *
 * 为什么要管：Python 默认的 .pyc 头里记着源文件的修改时间和大小，和磁盘上的 .py 对不上就当缓存过期、
 * 从源码重编。打包工具打 deb 之前把资源整个复制一遍，包里文件的时间全是打包那一刻，装好后没有一个
 * .pyc 对得上；安装目录普通用户又写不进去，于是每起一个 Python 进程都把用到的模块重编一遍
 * （11-24 在第十轮的包上实测：引入 openpyxl、docx、pptx、PIL 约 0.75 秒，缓存可用时约 0.22 秒）。
 * 按内容校验的 .pyc 头里记的是源文件内容的校验值，和文件时间无关，哪种包、怎么复制都不失效。
 */
import { ENTRY_TYPE, MAX_LISTED_PATHS } from "./package-constants.mjs";
import { RUNTIME_INSTALL_DIR } from "./package-omitted.mjs";
import { RUNTIME } from "./runtimes-constants.mjs";

export const PYC_SUFFIX = ".pyc";
export const CACHE_DIR_NAME = "__pycache__";
/** .pyc 开头：4 字节魔数，4 字节标志（小端），再 8 字节（按内容校验时是校验值，否则是源文件的时间和大小）。 */
export const PYC_FLAGS_OFFSET = 4;
export const PYC_HEADER_BYTES = 16;
const PYC_FLAG_HASH_BASED = 0b01;
const PYC_FLAG_CHECK_SOURCE = 0b10;

/**
 * 编成哪一种（compileall 的 --invalidation-mode），和这一种在 .pyc 头里的标志；两个要一起改。
 * 选的是「按内容校验、每次引入都核对源文件」：以后有人直接改了安装目录里的 .py，Python 会发现并现编，
 * 不会不声不响地继续用旧缓存。比「不再核对」（unchecked-hash）每次多读一遍源文件算校验值，
 * 11-24 实测引入上面四个库是 235 毫秒对 221 毫秒，差得比同一种量两次之间的出入还小。
 */
export const INVALIDATION_MODE = "checked-hash";
export const REQUIRED_PYC_FLAGS = PYC_FLAG_HASH_BASED | PYC_FLAG_CHECK_SOURCE;

/** 报错里说一个 .pyc 是哪一种；flags 为 null 是文件头读不出来。 */
const FLAGS_UNREADABLE = "文件头读不出来";
const FLAGS_TEXT = {
  0: "按时间校验（装好后全部失效）",
  [PYC_FLAG_HASH_BASED]: "按内容校验、不核对源文件",
  [REQUIRED_PYC_FLAGS]: "按内容校验、每次核对源文件",
};

/**
 * 出包时编缓存的目录（相对内置 Python 的目录）：标准库和预装库都在里面。别处的 .py 不编：
 * bin/ 下的是直接执行的脚本，用不上缓存；lib/ 下 Tk 附带的 Tix 里有一个 Python 2 写法的文件，编不过也没人引入。
 */
export const COMPILED_DIR_PARENT = "lib";
export const COMPILED_DIR_NAME_PATTERN = /^python[0-9]+\.[0-9]+$/;
const COMPILED_SOURCE_PATTERN = /^(lib\/python([0-9]+)\.([0-9]+)\/(?:.+\/)?)([^/]+)\.py$/;

/** .pyc 头里的标志；不够长（不是 .pyc 或被截断）返回 null。 */
export function pycFlags(header) {
  if (header.length < PYC_HEADER_BYTES) return null;
  return header.readUInt32LE(PYC_FLAGS_OFFSET);
}

/**
 * relPath（相对内置 Python 的目录、用 / 分隔）要是该编缓存的源文件，返回它的 .pyc 该在的位置；不是返回 null。
 * 缓存文件名里的解释器标记跟着目录名里的版本走（lib/python3.12 → cpython-312）。
 */
export function expectedCache(relPath) {
  const match = COMPILED_SOURCE_PATTERN.exec(relPath);
  if (!match) return null;
  const [, dir, major, minor, name] = match;
  return `${dir}${CACHE_DIR_NAME}/${name}.cpython-${major}${minor}${PYC_SUFFIX}`;
}

function listed(paths) {
  const more = paths.length > MAX_LISTED_PATHS ? ` 等 ${paths.length} 个` : "";
  return `${paths.slice(0, MAX_LISTED_PATHS).join("、")}${more}`;
}

/**
 * files：内置 Python 目录下的普通文件，路径相对该目录、用 / 分隔。flagsOf(路径) 给出一个 .pyc 头里的标志，
 * 读不出来给 null。两条规则：
 *   1. 目录里每一个 .pyc 都得是 REQUIRED_PYC_FLAGS 那一种，不管它在哪个子目录；
 *   2. 该编缓存的目录里每一个 .py 都得有 .pyc。只查第一条的话，「旧缓存清掉了、新的没编」的包
 *      一个 .pyc 都没有，照样通过，而它在用户机器上和缓存全失效一样慢。
 */
export function bytecodeFailures(files, flagsOf) {
  const present = new Set(files);
  const wrongByKind = new Map();
  for (const file of files) {
    if (!file.endsWith(PYC_SUFFIX)) continue;
    const flags = flagsOf(file);
    if (flags === REQUIRED_PYC_FLAGS) continue;
    const kind = flags === null ? FLAGS_UNREADABLE : (FLAGS_TEXT[flags] ?? `标志是 ${flags}`);
    wrongByKind.set(kind, [...(wrongByKind.get(kind) ?? []), file]);
  }
  const want = FLAGS_TEXT[REQUIRED_PYC_FLAGS];
  const failures = [...wrongByKind].map(
    ([kind, paths]) =>
      `内置 Python 的字节码缓存应为「${want}」的那一种，这些不是（${kind}）：${listed(paths)}`,
  );
  const uncached = files.filter((file) => {
    const cache = expectedCache(file);
    return cache !== null && !present.has(cache);
  });
  if (uncached.length > 0) {
    failures.push(
      `内置 Python 的这些源文件没有字节码缓存（出包时没编或没编过）：${listed(uncached)}`,
    );
  }
  return failures;
}

const PYTHON_INSTALL_PREFIX = `${RUNTIME_INSTALL_DIR[RUNTIME.PYTHON]}/`;
/** 取包里全部 .pyc 用的通配（不带开头的 /，和包检查取别的文件时的写法一致）。 */
export const PACKAGED_PYC_GLOB = `${PYTHON_INSTALL_PREFIX.slice(1)}*${PYC_SUFFIX}`;

/** 包里的条目（path 是装好后的绝对路径）里属于内置 Python 的普通文件，路径换成相对内置 Python 目录的。 */
export function packagedPythonFiles(entries) {
  return entries
    .filter(
      (entry) => entry.type === ENTRY_TYPE.FILE && entry.path.startsWith(PYTHON_INSTALL_PREFIX),
    )
    .map((entry) => entry.path.slice(PYTHON_INSTALL_PREFIX.length));
}

/** 内置 Python 装好后的目录：从包里取出来的 .pyc 就放在临时目录下的这个位置。 */
export const PYTHON_INSTALL_DIR = RUNTIME_INSTALL_DIR[RUNTIME.PYTHON];
