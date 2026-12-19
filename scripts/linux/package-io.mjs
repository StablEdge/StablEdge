/**
 * check-package 读包文件的那一半：调 dpkg-deb、tar、rpm、rpm2cpio、cpio 取出元数据、文件清单、
 * 安装脚本和 /usr/bin 下的程序。命令不存在或失败都算检查不合格，不当成“跳过”。
 * 另有一个给装后检查用的：在装好的目录里找出 ELF 文件。读 .pyc 文件头的那部分在 package-bytecode-io.mjs，
 * 它从包里取文件、读文件的一段用的是这里的 extractMatching、withReadAt。
 * 只读不改；唯一会写、会删的是自己用 mkdtemp 建的临时目录。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  CHECK_EXIT,
  CLIENT_PROGRAMS,
  DEB_CONTROL_LISTING_SCRIPT,
  DEB_LISTING_SCRIPT,
  EXTRACT_DIR_PREFIX,
  EXTRACT_SCRIPT,
  HOST_PROGRAM,
  LIBPYTHON_PATTERN,
  MAX_GLIBC_VERSION,
  MAX_TOOL_OUTPUT_BYTES,
  PACKAGE_KIND_FILE,
  PACKAGE_REVISION_FILE,
  PACKAGE_VERSION_FILE,
  PKG_KIND,
  PYTHON_INSTALL_DIR,
  REGISTERED_HOOKS,
  RPM_FILE_QUERY,
  RPM_RECOMMENDS_QUERY,
  STATIC_PROGRAMS,
  TOOL,
  glibcChecked,
} from "./package-constants.mjs";
import {
  debMetadata,
  parseDebFields,
  parseRpmListing,
  parseTarListing,
  rpmInfoQuery,
  rpmMetadata,
} from "./package-core.mjs";
import {
  glibcFailure,
  hasElfMagic,
  isDynamicallyLinked,
  needsLoader,
  neededLibraries,
  neededSymbolVersions,
} from "./package-elf.mjs";
import { debHookNames, rpmHookQuery, rpmHooks } from "./package-hooks.mjs";
import { neededDependFailures } from "./package-needed.mjs";
import { packagedSources } from "./package-payload.mjs";
import { programLiteralFailures } from "./package-product.mjs";
import { hostProblems, tuiClientProblems } from "./package-tui.mjs";
import {
  RPM_REMOVAL_QUERIES,
  debUpdaterFacts,
  rpmFactsQuery,
  rpmUpdaterFacts,
} from "./package-updater-rules.mjs";
import { LINE_FEED } from "./runtimes-constants.mjs";

export class CheckError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function tool(command, args) {
  const result = spawnSync(command, args, { encoding: "utf-8", maxBuffer: MAX_TOOL_OUTPUT_BYTES });
  if (result.error?.code === "ENOENT") {
    throw new CheckError(
      CHECK_EXIT.FAILED,
      `找不到命令 ${command}；检查机器上要有 dpkg-deb、tar、rpm、rpm2cpio、cpio`,
    );
  }
  if (result.error || result.status !== 0) {
    const reason = result.error?.message ?? `exit=${result.status}`;
    throw new CheckError(
      CHECK_EXIT.FAILED,
      `${command} ${args.join(" ")} 失败（${reason}）：${String(result.stderr ?? "").trim()}`,
    );
  }
  return result.stdout;
}

function shell(script, ...args) {
  return tool(TOOL.SHELL, ["-c", script, TOOL.SHELL, ...args]);
}

function debHooks(file) {
  const names = debHookNames(shell(DEB_CONTROL_LISTING_SCRIPT, file));
  return Object.fromEntries(names.map((name) => [name, tool(TOOL.DPKG_DEB, ["-I", file, name])]));
}

function rpmUpdater(file) {
  const removalTexts = Object.fromEntries(
    Object.entries(RPM_REMOVAL_QUERIES).map(([name, flag]) => [
      name,
      tool(TOOL.RPM, ["-qp", flag, file]),
    ]),
  );
  return rpmUpdaterFacts(tool(TOOL.RPM, ["-qp", "--qf", rpmFactsQuery(), file]), removalTexts);
}

const READERS = {
  [PKG_KIND.DEB]: (file) => {
    const fieldsText = tool(TOOL.DPKG_DEB, ["-f", file]);
    return {
      meta: debMetadata(fieldsText),
      entries: parseTarListing(shell(DEB_LISTING_SCRIPT, file)),
      hooks: debHooks(file),
      updater: debUpdaterFacts(parseDebFields(fieldsText)),
    };
  },
  [PKG_KIND.RPM]: (file) => ({
    updater: rpmUpdater(file),
    meta: rpmMetadata(
      tool(TOOL.RPM, ["-qp", "--qf", rpmInfoQuery(), file]),
      tool(TOOL.RPM, ["-qp", "--requires", file]),
      tool(TOOL.RPM, ["-qp", RPM_RECOMMENDS_QUERY, file]),
    ),
    entries: parseRpmListing(
      tool(TOOL.RPM, ["-qp", "--qf", `[${RPM_FILE_QUERY}${LINE_FEED}]`, file]),
    ),
    hooks: rpmHooks(tool(TOOL.RPM, ["-qp", "--qf", rpmHookQuery(), file])),
  }),
};

/**
 * 返回 { meta, entries, hooks, updater }：元数据、文件清单、包里带的安装脚本（名字 → 正文）、
 * 更新安装小程序会看的那几项（package-updater-rules.mjs）。
 */
export function readPackage(kind, file) {
  return READERS[kind](file);
}

/** 登记的安装脚本各自的源文件内容（名字 → 正文）。 */
export function registeredHooks(kind, repoRoot) {
  return Object.fromEntries(
    Object.entries(REGISTERED_HOOKS[kind]).map(([name, source]) => [
      name,
      fs.readFileSync(path.join(repoRoot, source), "utf-8"),
    ]),
  );
}

/** 把包里匹配 pattern（相对根目录的路径或通配写法，不带开头的 /）的文件取到目录 dir 下的同一个相对位置。 */
export function extractMatching(kind, file, dir, pattern) {
  shell(EXTRACT_SCRIPT[kind], path.resolve(file), dir, pattern);
}

/** 把包里的 installed（绝对路径）取到目录 dir 下的同一个相对位置。 */
function extractFromPackage(kind, file, dir, installed) {
  extractMatching(kind, file, dir, installed.slice(1));
}

/**
 * 随包文件（package-payload.mjs 的 packagedSources：安装脚本要用的、两种包共用的），内容必须和仓库里
 * 登记的源文件逐字节相同：前一种由脚本以 root 身份装进系统配置，后一种原样进系统目录，和脚本本身一样
 * 不许在打包路上被改动。取不出来（包里没有）也记一项，和清单检查报的缺文件各报各的。
 * extract 只在单测里换：不用真包也能验「比了哪几个、怎样算不一致」。sources 不给就是图形包要比的那几个。
 */
export function payloadContentFailures(
  kind,
  file,
  repoRoot,
  extract = extractFromPackage,
  sources = packagedSources(kind),
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), EXTRACT_DIR_PREFIX));
  try {
    const failures = [];
    for (const [installed, source] of Object.entries(sources)) {
      try {
        extract(kind, file, dir, installed);
      } catch (err) {
        if (!(err instanceof CheckError)) throw err;
        failures.push(`取不出 ${installed}，没法和 ${source} 比对内容：${err.message}`);
        continue;
      }
      const extracted = path.join(dir, installed);
      // cpio 匹配不到时不报错，只是什么都不取。
      if (!fs.existsSync(extracted)) {
        failures.push(`取不出 ${installed}，没法和 ${source} 比对内容`);
        continue;
      }
      if (!fs.readFileSync(extracted).equals(fs.readFileSync(path.join(repoRoot, source)))) {
        failures.push(`${installed} 的内容和仓库里登记的源文件 ${source} 不一致`);
      }
    }
    return failures;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** 仓库里只有一行的登记文件的内容（去掉首尾空白）；文件不存在返回 null。 */
function readOneLineFile(repoRoot, relative) {
  const file = path.join(repoRoot, relative);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf-8").trim() : null;
}

/** 修订号文件的内容（去掉首尾空白）；文件不存在返回 null。 */
export function readRevisionFile(repoRoot) {
  return readOneLineFile(repoRoot, PACKAGE_REVISION_FILE);
}

/** 版本号文件的内容（去掉首尾空白）；文件不存在返回 null。 */
export function readPackageVersionFile(repoRoot) {
  return readOneLineFile(repoRoot, PACKAGE_VERSION_FILE);
}

/** 打开文件，把“读其中一段”的函数交给 use。主程序有一百多 MB，只读用得到的几段，不整个读进内存。 */
export function withReadAt(file, use) {
  const fd = fs.openSync(file, "r");
  try {
    return use((offset, length) => {
      const buffer = Buffer.alloc(length);
      return buffer.subarray(0, fs.readSync(fd, buffer, 0, length, offset));
    });
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 一个程序的不合格项：要求的 glibc 超线；登记为必须静态链接的却是动态链接；终端版客户端、命令行小程序链了图形界面的
 * 库或者大得不像纯客户端（包里放成了主 crate 那个同名程序）；纯终端宿主链了图形界面的库。
 * needed 不是 null 时再查「声明的硬依赖盖住了它点名要的库」：{ kind, depends, glibcDepend }。导出只为单测。
 */
export function programElfFailures(program, file, needed = null) {
  if (!fs.existsSync(file)) return [`包里取不出 ${program}，没法查它要求的 glibc 版本和链接方式`];
  try {
    return withReadAt(file, (readAt) => {
      const failures = [];
      const glibc = glibcFailure(program, neededSymbolVersions(readAt), MAX_GLIBC_VERSION);
      if (glibc) failures.push(glibc);
      if (STATIC_PROGRAMS.includes(program) && isDynamicallyLinked(readAt)) {
        failures.push(
          `${program} 是动态链接的，必须静态链接（动态链接的会被 LD_PRELOAD 塞进别的库）`,
        );
      }
      const libraries = STATIC_PROGRAMS.includes(program) ? [] : neededLibraries(readAt);
      if (CLIENT_PROGRAMS.includes(program)) {
        failures.push(...tuiClientProblems(program, { bytes: fs.statSync(file).size, libraries }));
      }
      if (program === HOST_PROGRAM) failures.push(...hostProblems(program, { libraries }));
      if (needed !== null) {
        const { kind, depends, glibcDepend } = needed;
        failures.push(...neededDependFailures(kind, program, libraries, depends, glibcDepend));
      }
      return failures;
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : err;
    return [`读不出 ${program} 要求的 glibc 版本和链接方式：${reason}`];
  }
}

/**
 * dir（装好的包里的一个目录）下的 ELF 文件分三类：loadable 是加载时要找库、解符号的（路径相对 dir），
 * staticCount 是不用找的个数，unreadable 是开头是 ELF 标记却读不出来的（逐个带原因）。不跟符号链接。
 */
export function elfFilesUnder(dir) {
  const found = { loadable: [], staticCount: 0, unreadable: [] };
  if (!fs.existsSync(dir)) return { ...found, unreadable: [`目录不存在：${dir}`] };
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const relative = path.relative(dir, path.join(entry.parentPath, entry.name));
    try {
      const loadable = withReadAt(path.join(dir, relative), (readAt) =>
        hasElfMagic(readAt) ? needsLoader(readAt) : null,
      );
      if (loadable === true) found.loadable.push(relative);
      if (loadable === false) found.staticCount += 1;
    } catch (err) {
      found.unreadable.push(`${relative}：${err instanceof Error ? err.message : err}`);
    }
  }
  return found;
}

/**
 * 把包里我们自己编的程序取到临时目录，逐个查要求的 glibc 版本和链接方式；要查哪几个按包型取（spec.binPrograms）。
 * 包型要求时（spec.neededCovered），/usr/bin 下的程序点名要的库还要被 depends（包里声明的硬依赖，只有名字）盖住；
 * ffmpeg 不在内：它不在 /usr/bin，安装目录下随包的程序和库缺不缺库由装好以后的 ldd 检查管。返回不合格项。
 */
export function elfFailures(kind, file, spec, depends) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), EXTRACT_DIR_PREFIX));
  const needed = spec.neededCovered ? { kind, depends, glibcDepend: spec.glibcDepend[kind] } : null;
  try {
    const failures = [];
    for (const [glob, programs] of glibcChecked(spec.binPrograms)) {
      try {
        extractMatching(kind, file, dir, glob);
      } catch (err) {
        if (!(err instanceof CheckError)) throw err;
        // 包里没有这组程序时 tar 会报错：记成一项不合格，别的组和已经查出的问题照样要报。
        failures.push(`取不出 ${glob}，没法查要求的 glibc 版本：${err.message}`);
        continue;
      }
      for (const program of programs) {
        const binNeeded = spec.binPrograms.includes(program) ? needed : null;
        failures.push(...programElfFailures(program, path.join(dir, program), binNeeded));
      }
    }
    return failures;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * 瘦身-8：解释器的共享库不进包（清单里有没有由 package-omitted.mjs 查），这里查包里的内置 Python 目录下没有一个 ELF
 * 点名要它：有的话那个程序或模块装好就加载不了。只取 Python 目录：别的程序（node、ffmpeg、我们自己编的）不链它，
 * 冻结的辅助程序把自己的那一份包在自身里。extract 只在单测里换。返回不合格项。
 */
export function libpythonNeededFailures(kind, file, extract = extractMatching) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), EXTRACT_DIR_PREFIX));
  try {
    try {
      extract(kind, file, dir, `${PYTHON_INSTALL_DIR.slice(1)}/*`);
    } catch (err) {
      if (!(err instanceof CheckError)) throw err;
      return [`取不出 ${PYTHON_INSTALL_DIR}，没法查有没有程序要解释器的共享库：${err.message}`];
    }
    const root = path.join(dir, PYTHON_INSTALL_DIR);
    const { loadable, unreadable } = elfFilesUnder(root);
    const failures = unreadable.map((what) => `查不了有没有程序要解释器的共享库：${what}`);
    for (const relative of loadable) {
      const installed = path.posix.join(PYTHON_INSTALL_DIR, relative.split(path.sep).join("/"));
      try {
        const wanted = withReadAt(path.join(root, relative), neededLibraries).filter((library) =>
          LIBPYTHON_PATTERN.test(library),
        );
        for (const library of wanted) {
          failures.push(`${installed} 要 ${library}，可解释器的共享库已经不进包了（瘦身-8）`);
        }
      } catch (err) {
        failures.push(`读不出 ${installed} 要哪些库：${err instanceof Error ? err.message : err}`);
      }
    }
    return failures;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * 包里自己编的程序里的字面量（spec.programLiterals，规则在 package-product.mjs）：取到临时目录逐个读进来找。
 * 取不出来也记一项。extract 只在单测里换。返回不合格项。
 */
export function programLiteralIoFailures(kind, file, literals, extract = extractMatching) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), EXTRACT_DIR_PREFIX));
  try {
    const failures = [];
    for (const program of literals.programs) {
      try {
        extract(kind, file, dir, program.slice(1));
      } catch (err) {
        if (!(err instanceof CheckError)) throw err;
        failures.push(`取不出 ${program}，没法查它里面的字面量：${err.message}`);
        continue;
      }
      const extracted = path.join(dir, program);
      if (!fs.existsSync(extracted)) {
        failures.push(`取不出 ${program}，没法查它里面的字面量`);
        continue;
      }
      failures.push(...programLiteralFailures(program, fs.readFileSync(extracted), literals));
    }
    return failures;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * 纯终端包的包型标记（PACKAGE_KIND_FILE）：内容去掉首尾空白后必须正好是包型（deb、rpm）。宿主的自更新按它
 * 选下哪一种包，写错了会下错包。文件在不在由清单检查管（spec.requiredFiles），这里取不出来也记一项。
 * extract 只在单测里换。返回不合格项。
 */
export function packageKindFailures(kind, file, extract = extractMatching) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), EXTRACT_DIR_PREFIX));
  try {
    try {
      extract(kind, file, dir, PACKAGE_KIND_FILE.slice(1));
    } catch (err) {
      if (!(err instanceof CheckError)) throw err;
      return [`取不出 ${PACKAGE_KIND_FILE}，没法查包型标记：${err.message}`];
    }
    const extracted = path.join(dir, PACKAGE_KIND_FILE);
    if (!fs.existsSync(extracted)) return [`取不出 ${PACKAGE_KIND_FILE}，没法查包型标记`];
    const content = fs.readFileSync(extracted, "utf-8").trim();
    return content === kind
      ? []
      : [`${PACKAGE_KIND_FILE} 的内容是 ${JSON.stringify(content)}，应为 ${JSON.stringify(kind)}`];
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
