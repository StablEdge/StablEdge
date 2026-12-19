#!/usr/bin/env node
/**
 * Linux 安装包检查，两种用法：
 *
 *   node scripts/linux/check-package.mjs --deb <文件> [--rpm <文件>] [--flavor <包型>] [--version <版本>] [--revision <修订号>]
 *     看包文件本身（不安装）：名称、版本、架构、维护者、依赖、许可、主页，说明里有没有占位；
 *     更新安装小程序会拒收的几种情形（包太大、没写安装后大小、带 epoch、要卸别的包）；
 *     包内文件的属主、权限、特权能力、位置、必备文件、该去掉的文件、占位目录、装到磁盘上的总大小；
 *     安装脚本和它要用的文件是不是和登记的一致；/usr/bin 下这种包型的程序和 ffmpeg 要求的 glibc 版本，
 *     沙箱启动器是不是静态链接，终端版客户端和命令行小程序是不是不链图形界面的库、大小像不像纯客户端，
 *     纯终端宿主是不是不链图形界面的库；纯终端包声明的硬依赖盖不盖得住程序点名要的库、标记文件对不对；
 *     内置 Python 的字节码缓存是不是按内容校验的那一种、该有的是不是都有；
 *     更新安装小程序和它的授权文件：带应用内更新的包两样都要有、不带的两样都不能有，内置的公钥和主程序同一把。
 *     --flavor 是包型，一次只查一种：desktop（纯图形，不给就是它）或 terminal（纯终端）。两种包的包名、
 *     简介、依赖、/usr/bin 下的程序、许带的位置不一样；纯终端包必须声明和图形包冲突，不许带更新安装小程序
 *    （package-flavor.mjs）。
 *     修订号以 src-tauri/linux/package-revision 为准，两种包都必须带这个修订号；文件不在就不查。
 *     --revision 只用来核对，和文件不一致就失败。版本号、修订号不合 version-rule.mjs 的规则也不查。
 *     需要 dpkg-deb、tar、rpm、rpm2cpio、cpio 五个命令。
 *
 *   node scripts/linux/check-package.mjs --installed [--root <目录>] [--flavor <包型>]
 *     在装好包的机器上跑：内置的 python、pip、node、npm、npx、rg、ffmpeg 各自执行一次并比对版本；
 *     沙箱启动器打版本、连接器跑自检、辅助程序打帮助、用包里的集成脚本开一次 bash（家目录换成临时空目录）；
 *     沙箱启动器跑一次自检，只看它报的接口代数够不够主程序要求的（沙箱建不建得起来不在这里查）；
 *     包里带了更新安装小程序的，不带参数跑一次，应当拒绝；
 *     主程序在没有显示的环境里起一次，要走得到自己的第一行日志；主程序、两个辅助程序和安装目录下随包的
 *     程序和库用 ldd -r 查有没有缺的库、缺的符号；桌面入口有没有登记 stabledge:// 链接并交给主程序
 *    （纯终端包反过来：系统里不该有这个桌面入口）。
 *     要在只装了这个包、别的什么都没补装的系统上跑才作数：补装的东西会顺带把漏写、写错的依赖补上。
 *     只依赖本目录下的文件，可以把 scripts/linux 整个拷到测试机，用包里自带的 node 来跑。
 *
 * 退出码：0 全部通过，1 有不合格项，2 参数错误，3 不是 Linux。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { requiredRelease } from "./apply-revision.mjs";
import {
  BUNDLED_PROGRAM,
  CLI_PROGRAM,
  CHECK_EXIT,
  CHECK_LOG_PREFIX,
  CHECK_OPTION,
  CLEAN_PATH,
  DESKTOP_ENTRY_FILE,
  FFMPEG_VERSION_FLAG,
  HOST_PROGRAM,
  INSTALL_PREFIX,
  PACKAGE_REVISION_FILE,
  PKG_KIND,
  SANDBOX_PROGRAM,
  STATIC_PROGRAMS,
  TUI_PROGRAM,
  VERSION_FLAG,
  VERSION_LIKE,
} from "./package-constants.mjs";
import { bytecodeFailures, packagedPythonFiles } from "./package-bytecode.mjs";
import { packagedPycFlags } from "./package-bytecode-io.mjs";
import { checkEntries, checkMetadata } from "./package-core.mjs";
import { REQUIRED_MIME_TYPES, desktopEntryFailures } from "./package-desktop.mjs";
import { DEFAULT_FLAVOR, flavorSpec } from "./package-flavor.mjs";
import { hookExitFailures, hookFailures } from "./package-hooks.mjs";
import { packagedSources, payloadFailures } from "./package-payload.mjs";
import { definedDynamicSymbols } from "./package-elf.mjs";
import {
  INTERPRETER_PROGRAM,
  INTERPRETER_SYMBOLS_MISSING,
  LDD_COMMAND,
  LDD_RESOLVE_FLAG,
  bundledLinkage,
  linkageProbe,
  linkageProblems,
  providedSymbols,
} from "./package-linkage.mjs";
import { omittedFailures } from "./package-omitted.mjs";
import { forbiddenDistFailures } from "./package-product.mjs";
import { behaviourProbes } from "./package-probes.mjs";
import { lockedPythonLibFailures } from "./package-python-libs.mjs";
import { updateHelperFailures } from "./package-update-helper-io.mjs";
import { updaterFailures } from "./package-updater-rules.mjs";
import {
  CheckError,
  elfFailures,
  elfFilesUnder,
  libpythonNeededFailures,
  packageKindFailures,
  payloadContentFailures,
  programLiteralIoFailures,
  readPackage,
  registeredHooks,
  withReadAt,
} from "./package-io.mjs";
import {
  LINE_FEED,
  LOCK_FILE_NAME,
  PROBE_TIMEOUT_MS,
  RUNTIME,
  SUPPORTED_PLATFORM,
} from "./runtimes-constants.mjs";
import { formatMiB, versionOutputMatches } from "./runtimes-core.mjs";
import { runProbe } from "./runtimes-io.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..");
const DEFAULT_ROOT = "/";
const PROBE_HOME_PREFIX = "stabledge-check-home-";
const USAGE = `用法：check-package.mjs --${CHECK_OPTION.DEB} <文件> [--${CHECK_OPTION.RPM} <文件>] [--${CHECK_OPTION.FLAVOR} <包型>] [--${CHECK_OPTION.VERSION} <版本>] [--${CHECK_OPTION.REVISION} <修订号>]
      check-package.mjs --${CHECK_OPTION.INSTALLED} [--${CHECK_OPTION.ROOT} <目录>] [--${CHECK_OPTION.FLAVOR} <包型>]`;

function log(message) {
  console.log(`${CHECK_LOG_PREFIX} ${message}`);
}

function parseCli(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        [CHECK_OPTION.DEB]: { type: "string" },
        [CHECK_OPTION.RPM]: { type: "string" },
        [CHECK_OPTION.FLAVOR]: { type: "string", default: DEFAULT_FLAVOR },
        [CHECK_OPTION.VERSION]: { type: "string" },
        [CHECK_OPTION.REVISION]: { type: "string" },
        [CHECK_OPTION.INSTALLED]: { type: "boolean", default: false },
        [CHECK_OPTION.ROOT]: { type: "string" },
        [CHECK_OPTION.HELP]: { type: "boolean", default: false },
      },
    }));
  } catch (err) {
    throw new CheckError(CHECK_EXIT.USAGE, err instanceof Error ? err.message : String(err));
  }
  const files = {
    [PKG_KIND.DEB]: values[CHECK_OPTION.DEB],
    [PKG_KIND.RPM]: values[CHECK_OPTION.RPM],
  };
  const hasFiles = Object.values(files).some((file) => file !== undefined);
  if (!values[CHECK_OPTION.HELP] && hasFiles === values[CHECK_OPTION.INSTALLED]) {
    throw new CheckError(
      CHECK_EXIT.USAGE,
      `要么给包文件，要么给 --${CHECK_OPTION.INSTALLED}，二选一`,
    );
  }
  let spec;
  try {
    spec = flavorSpec(values[CHECK_OPTION.FLAVOR]);
  } catch (err) {
    throw new CheckError(CHECK_EXIT.USAGE, `--${CHECK_OPTION.FLAVOR}：${err.message}`);
  }
  return {
    help: values[CHECK_OPTION.HELP],
    files,
    spec,
    installed: values[CHECK_OPTION.INSTALLED],
    root: values[CHECK_OPTION.ROOT] ?? DEFAULT_ROOT,
    version: values[CHECK_OPTION.VERSION] ?? null,
    revision: values[CHECK_OPTION.REVISION] ?? null,
  };
}

/**
 * 期望的版本和修订号，两样都过了版本号规则。修订号以仓库里的文件为准，命令行给的只用来核对，
 * 不能代替文件：出包时写到两种包上的修订号读的就是这个文件，让命令行说了算，就查不出包和仓库对不上。
 * 版本可以另给，但仓库自己的版本号的闸（package.json 对 src-tauri/linux/package-version）照样要过。
 */
function expectedRelease(cliVersion, cliRevision) {
  const release = requiredRelease(REPO_ROOT, cliVersion);
  if (cliRevision !== null && cliRevision !== release.revision) {
    throw new CheckError(
      CHECK_EXIT.FAILED,
      `--${CHECK_OPTION.REVISION} 给的是 ${cliRevision}，${PACKAGE_REVISION_FILE} 里是 ${release.revision}；修订号以文件为准`,
    );
  }
  return release;
}

function checkPackageFile(kind, file, expectedVersion, revision, spec) {
  if (!fs.existsSync(file)) return { meta: null, failures: [`文件不存在：${file}`] };
  const { meta, entries, hooks, updater } = readPackage(kind, file);
  if (entries.length === 0) return { meta, failures: ["读不出包里的文件清单"] };
  const { failures, installedBytes } = checkEntries(entries, spec);
  log(`${kind} · ${entries.length} 个条目，装到磁盘上 ${formatMiB(installedBytes)}`);
  const pycFlagsByPath = packagedPycFlags(kind, file);
  return {
    meta,
    failures: [
      ...checkMetadata(meta, expectedVersion, revision, spec),
      ...updaterFailures(updater, fs.statSync(file).size, spec.conflicts),
      ...failures,
      ...omittedFailures(entries),
      ...lockedPythonLibFailures(entries),
      ...forbiddenDistFailures(entries, spec.forbiddenPythonDists),
      ...hookFailures(hooks, registeredHooks(kind, REPO_ROOT)),
      ...hookExitFailures(hooks),
      ...payloadFailures(kind, entries),
      ...payloadContentFailures(
        kind,
        file,
        REPO_ROOT,
        undefined,
        packagedSources(kind, spec.sharedFiles),
      ),
      ...elfFailures(kind, file, spec, meta.depends),
      ...libpythonNeededFailures(kind, file),
      ...(spec.packageKind ? packageKindFailures(kind, file) : []),
      ...(spec.programLiterals ? programLiteralIoFailures(kind, file, spec.programLiterals) : []),
      // 不许带应用内更新的包型：小程序和授权文件落在允许位置之外，上面已经报了；主程序里有没有公钥不查。
      ...(spec.inAppUpdate ? updateHelperFailures(kind, file, REPO_ROOT, entries) : []),
      ...bytecodeFailures(
        packagedPythonFiles(entries),
        (cache) => pycFlagsByPath.get(cache) ?? null,
      ),
    ],
  };
}

function runPackageChecks(files, cliVersion, cliRevision, spec) {
  const { version, revision } = expectedRelease(cliVersion, cliRevision);
  log(`期望版本 ${version}，修订号 ${revision}，包型 ${spec.flavor}（${spec.label}）`);
  let failed = 0;
  // 两种包各自对过同一个修订号，不用再互相比。
  for (const kind of Object.values(PKG_KIND)) {
    if (files[kind] === undefined) continue;
    const { failures } = checkPackageFile(kind, files[kind], version, revision, spec);
    for (const failure of failures) log(`FAIL ${kind} · ${failure}`);
    if (failures.length === 0) log(`OK ${kind} · ${files[kind]}`);
    failed += failures.length;
  }
  return failed;
}

function lockedVersions() {
  const lock = JSON.parse(fs.readFileSync(path.join(HERE, LOCK_FILE_NAME), "utf-8"));
  return Object.fromEntries(
    Object.values(RUNTIME).map((name) => [name, lock.runtimes[name].version]),
  );
}

/**
 * 我们自己编的、只问版本的那几个：只证明起得来、答得出版本（版本对不对得上包，编它的那一步当场查过）。
 * 不调客户端的自检：自检要连上或拉起宿主，那是终端版自己的实测要验的。纯终端包的 /usr/bin/stabledge 是软链，
 * 经它问一次，证明指向的程序在。
 */
const VERSION_ONLY_PROGRAMS = [TUI_PROGRAM, HOST_PROGRAM, CLI_PROGRAM];

/** 每个程序期望的版本（null 表示只要求输出里有版本号）和问版本用的参数。 */
function programExpectations(versions, spec) {
  const present = [...spec.binPrograms, ...Object.keys(spec.binLinks)];
  return [
    [BUNDLED_PROGRAM.PYTHON3, versions[RUNTIME.PYTHON], VERSION_FLAG],
    [BUNDLED_PROGRAM.PYTHON, versions[RUNTIME.PYTHON], VERSION_FLAG],
    [BUNDLED_PROGRAM.PIP, null, VERSION_FLAG],
    [BUNDLED_PROGRAM.PIP3, null, VERSION_FLAG],
    [BUNDLED_PROGRAM.NODE, versions[RUNTIME.NODE], VERSION_FLAG],
    [BUNDLED_PROGRAM.NPM, null, VERSION_FLAG],
    [BUNDLED_PROGRAM.NPX, null, VERSION_FLAG],
    [BUNDLED_PROGRAM.RG, versions[RUNTIME.RIPGREP], VERSION_FLAG],
    // ffmpeg 的版本写在编译脚本里，测试机上没有那份脚本；这里只证明它在这台机器上起得来。
    [BUNDLED_PROGRAM.FFMPEG, null, FFMPEG_VERSION_FLAG],
    // 只证明启动器起得来。沙箱建不建得起来要看这台机器的内核和 AppArmor，容器里多半建不了，不在这里查。
    [SANDBOX_PROGRAM, null, VERSION_FLAG],
    ...VERSION_ONLY_PROGRAMS.filter((program) => present.includes(program)).map((program) => [
      program,
      null,
      VERSION_FLAG,
    ]),
  ];
}

function firstLine(text) {
  return String(text).split(LINE_FEED, 1)[0];
}

/**
 * 用一个临时的空家目录真跑一次：终端集成脚本会先加载用户自己的 bash 配置，辅助程序一启动就往家目录
 * 写日志，这两样都不该落在跑检查的人的家目录里，也不该影响结果。
 */
function runBehaviourProbes(root, env, report, spec) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), PROBE_HOME_PREFIX));
  try {
    for (const probe of behaviourProbes(root, spec.binPrograms)) {
      if (probe.optional === true && !fs.existsSync(probe.command)) {
        log(`跳过 ${probe.label} · 包里没带这个程序`);
        continue;
      }
      const result = runProbe(probe.command, probe.args, {
        env: { ...env, HOME: home },
        timeout: PROBE_TIMEOUT_MS,
        input: probe.input,
      });
      const passed = (result.ok || probe.exitIgnored === true) && probe.passed(result.output);
      const shown = probe.shown ? probe.shown(result.output) : firstLine(result.output);
      const actual = JSON.stringify(shown);
      report(passed, probe.label, passed ? "通过" : `要有${probe.want}，实际：${actual}`);
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

/**
 * 要的库、要的符号是不是都找得到。主程序和两个辅助程序各报一行；安装目录下随包的程序和库有几十个，
 * 合成一行。静态链接的不依赖系统里的库，不用查。
 */
/** 内置 python3 导出的符号（给扩展模块对缺的符号用）；读不出来返回 null。 */
function interpreterSymbols(root) {
  try {
    return withReadAt(path.join(root, INTERPRETER_PROGRAM), definedDynamicSymbols);
  } catch {
    return null;
  }
}

function runLinkageChecks(root, env, report, spec) {
  const problemsOf = (file, provided) => {
    const probe = linkageProbe(root, file);
    const options = { env: { ...env, ...probe.env }, timeout: PROBE_TIMEOUT_MS };
    return linkageProblems(runProbe(probe.command, probe.args, options), provided);
  };
  const ldd = `${LDD_COMMAND} ${LDD_RESOLVE_FLAG}`;
  for (const program of spec.binPrograms.filter((name) => !STATIC_PROGRAMS.includes(name))) {
    const problems = problemsOf(program, null);
    report(problems.length === 0, `${ldd} ${program}`, problems.join("；") || "不缺库，不缺符号");
  }
  const symbols = interpreterSymbols(root);
  const { loadable, staticCount, unreadable } = elfFilesUnder(path.join(root, INSTALL_PREFIX));
  if (symbols === null) unreadable.push(INTERPRETER_SYMBOLS_MISSING);
  const results = loadable.map((relative) => {
    const file = path.posix.join(INSTALL_PREFIX, relative);
    return { file, problems: problemsOf(file, providedSymbols(file, symbols)) };
  });
  const { ok, detail } = bundledLinkage(results, staticCount, unreadable);
  report(ok, `${ldd} ${INSTALL_PREFIX} 下的程序和库`, detail);
}

/**
 * 只看文件写得对不对；系统是不是真把链接分给它，要有桌面环境的查询工具才问得到，由 verify-install.sh 另查。
 * 不带桌面入口的包型反过来：系统里有这个文件，说明装的不是这种包，或者改包时没删干净。
 */
function checkDesktopEntry(root, report, spec) {
  const file = path.join(root, DESKTOP_ENTRY_FILE);
  if (!spec.desktopEntry) {
    const absent = !fs.existsSync(file);
    const detail = absent ? "没有（这种包不带桌面入口）" : "这种包不该带桌面入口，系统里却有";
    report(absent, DESKTOP_ENTRY_FILE, detail);
    return;
  }
  const failures = fs.existsSync(file)
    ? desktopEntryFailures(fs.readFileSync(file, "utf-8"))
    : ["文件不存在"];
  const passed = `登记了 ${REQUIRED_MIME_TYPES.join("、")}，都交给主程序`;
  report(failures.length === 0, DESKTOP_ENTRY_FILE, failures.join("；") || passed);
}

function runInstalledChecks(root, spec) {
  log(`包型 ${spec.flavor}（${spec.label}）`);
  // 环境里只留最基本的 PATH：程序要是靠 PATH 才找得到同目录的伙伴，在这里就会露出来。
  const env = { PATH: CLEAN_PATH, HOME: process.env.HOME ?? DEFAULT_ROOT };
  let failed = 0;
  const report = (ok, label, detail) => {
    log(`${ok ? "OK" : "FAIL"} ${label} · ${detail}`);
    if (!ok) failed += 1;
  };
  for (const [program, version, flag] of programExpectations(lockedVersions(), spec)) {
    const probe = runProbe(path.join(root, program), [flag], {
      env,
      timeout: PROBE_TIMEOUT_MS,
    });
    const matches = version
      ? versionOutputMatches(probe.output, version)
      : VERSION_LIKE.test(firstLine(probe.output));
    const expected = version ? `期望 ${version}，` : "";
    report(
      probe.ok && matches,
      `${program} ${flag}`,
      probe.ok && matches ? firstLine(probe.output) : `${expected}实际：${firstLine(probe.output)}`,
    );
  }
  runBehaviourProbes(root, env, report, spec);
  runLinkageChecks(root, env, report, spec);
  checkDesktopEntry(root, report, spec);
  return failed;
}

function main() {
  const cli = parseCli(process.argv.slice(2));
  if (cli.help) {
    console.log(USAGE);
    return CHECK_EXIT.OK;
  }
  if (process.platform !== SUPPORTED_PLATFORM) {
    throw new CheckError(
      CHECK_EXIT.UNSUPPORTED_PLATFORM,
      `只能在 ${SUPPORTED_PLATFORM} 上运行，当前平台 ${process.platform}`,
    );
  }
  const failed = cli.installed
    ? runInstalledChecks(cli.root, cli.spec)
    : runPackageChecks(cli.files, cli.version, cli.revision, cli.spec);
  log(failed === 0 ? "全部通过" : `有 ${failed} 项不合格`);
  return failed === 0 ? CHECK_EXIT.OK : CHECK_EXIT.FAILED;
}

try {
  process.exitCode = main();
} catch (err) {
  if (!(err instanceof CheckError)) throw err;
  console.error(`${CHECK_LOG_PREFIX} ${err.message}`);
  if (err.code === CHECK_EXIT.USAGE) console.error(USAGE);
  process.exitCode = err.code;
}
