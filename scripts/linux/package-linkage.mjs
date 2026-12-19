/**
 * check-package 的纯逻辑之四：装好的包上，程序和随包的库要的库、要的符号是不是都找得到。
 * 只看「库在不在」不够。11-20 的 deb 在干净的 Ubuntu 24.04 上，声卡库的名字被一个不全的兼容库顶了：
 * 库在，ldd 不报缺，主程序一启动就因为缺符号退出。所以要让加载器把符号也逐个解一遍。
 * 这里只有「怎么查、怎样算过」，不碰文件系统、不起进程；执行在 check-package.mjs。
 * 查不到的：两个辅助程序运行时才从自身解出来的那批库，靠 package-probes.mjs 真跑一次。
 */
import path from "node:path";

import { BUNDLED_PROGRAM, INSTALL_PREFIX, MAX_LISTED_PATHS } from "./package-constants.mjs";

export const LDD_COMMAND = "ldd";
/** 不带它 ldd 只列出各个库落在哪；带上才把要的符号逐个解一遍，解不出来的报出来。 */
export const LDD_RESOLVE_FLAG = "-r";
/** 缺库。库在但版本不够（version `GLIBC_2.38' not found）也是这两个词。 */
const LDD_MISSING_MARK = "not found";
const LDD_UNDEFINED_MARK = "undefined symbol";
const PROBLEM_MARKS = [LDD_MISSING_MARK, LDD_UNDEFINED_MARK];
/** 缺符号那一行里的符号名（后面可能跟着 ", version …"）。 */
const UNDEFINED_SYMBOL_PATTERN = new RegExp(`${LDD_UNDEFINED_MARK}: ([^\\s,]+)`);

const PYTHON_DIR = `${INSTALL_PREFIX}/python`;
/**
 * 给扩展模块提供 Py 开头那批符号的程序。内置的 python3 静态带着解释器并导出这些符号；解释器的共享库
 * libpython3.x.so.1.0 瘦身-8 去掉了，不能再像以前那样把它和模块一起装上查（程序自己又装不进别的进程）。
 */
export const INTERPRETER_PROGRAM = BUNDLED_PROGRAM.PYTHON3;
const SHARED_OBJECT_PATTERN = /\.so(\.\d+)*$/;
export const INTERPRETER_SYMBOLS_MISSING = `读不出 ${INTERPRETER_PROGRAM} 导出的符号，Python 扩展模块没法查`;

/**
 * ldd -r 的结果里说缺库、缺符号的行（重复的只留一条）。probe 是 runProbe 的返回值。
 * provided 是加载它的进程会给的符号（Set，见 providedSymbols）：缺的符号在里面就不算问题；缺库照报。
 * ldd 自己失败（没装、文件它认不了）而又没有这两类行时，把第一行原样当成一项：不能当成“没问题”。
 */
export function linkageProblems(probe, provided = null) {
  const lines = String(probe.output)
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/\s+/g, " "));
  const flagged = [
    ...new Set(lines.filter((line) => PROBLEM_MARKS.some((mark) => line.includes(mark)))),
  ];
  // 有缺的行时 ldd 可能以非 0 退出：那一行全是解释器给的符号时，放过以后就是没问题。
  if (flagged.length === 0 && !probe.ok) return [lines[0]];
  return flagged.filter((line) => {
    const symbol = UNDEFINED_SYMBOL_PATTERN.exec(line)?.[1];
    return !(symbol !== undefined && provided?.has(symbol));
  });
}

/**
 * Python 的扩展模块不自己链接解释器，Py 开头的那批符号由加载它的解释器提供，单独查一定报缺。
 * 内置 Python 目录下的库都是装进解释器进程里用的，它们缺的符号拿解释器程序真导出的那张表来对：
 * 对得上的是运行时会给的，对不上的才是真缺，不用按符号名去猜哪些该放过。
 */
function loadedIntoInterpreter(file) {
  return file.startsWith(`${PYTHON_DIR}/`) && SHARED_OBJECT_PATTERN.test(file);
}

/** file（装好后的路径）缺的符号拿哪张表来对：装进解释器的库用 interpreterSymbols，别的不对（null）。 */
export function providedSymbols(file, interpreterSymbols) {
  return loadedIntoInterpreter(file) ? interpreterSymbols : null;
}

/**
 * 一个文件怎么查：命令、参数、要额外加的环境变量（现在都不加）。file 是装好后的路径，
 * root 是包装到的根目录（真装的是 /，解包查看的是解包目录）。
 */
export function linkageProbe(root, file) {
  return {
    command: LDD_COMMAND,
    args: [LDD_RESOLVE_FLAG, path.posix.join(root, file)],
    env: {},
  };
}

/**
 * 安装目录下一批文件的结果合成一句。results 每项是 { file, problems }；staticCount 是纯静态、
 * 不用查的个数；unreadable 是没法查的说明（文件读不了、解释器导出的符号读不出）。一个要查的都没有也算不合格：
 * 内置的 python、node、ffmpeg 都是动态链接的，一个都没找到说明目录不对。
 */
export function bundledLinkage(results, staticCount, unreadable) {
  const failed = results.filter(({ problems }) => problems.length > 0);
  const lines = [
    ...unreadable,
    ...failed.map(({ file, problems }) => {
      const more = problems.length > 1 ? `（共 ${problems.length} 处）` : "";
      return `${file}：${problems[0]}${more}`;
    }),
  ];
  if (results.length === 0) lines.push("一个动态链接的程序或库都没找到");
  if (lines.length === 0) {
    return {
      ok: true,
      detail: `${results.length} 个程序和库不缺库、不缺符号（另有 ${staticCount} 个纯静态的不用查）`,
    };
  }
  const rest = lines.length - MAX_LISTED_PATHS;
  const listed = lines.slice(0, MAX_LISTED_PATHS).join("；");
  return { ok: false, detail: rest > 0 ? `${listed}；另有 ${rest} 项` : listed };
}
