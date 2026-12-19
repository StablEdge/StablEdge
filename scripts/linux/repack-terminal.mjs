#!/usr/bin/env node
/**
 * 从图形包改出纯终端包（包名 <包名>-tui，给没有桌面的机器；包名、命令按 STABLEDGE_LINUX_PRODUCT 的形态取，见
 * package-flavor.mjs）。对齐稿 v2 §9.2「出包工具只换输入」：辅助程序、内置运行时和其余文件取自图形包；去掉图形主程序、
 * 命令行小程序、桌面入口、图标、类型登记、更新安装小程序和它的授权文件、要开窗口的内置插件；加上这一次另编的纯终端
 * 宿主和终端版客户端、用户敲的命令（软链到客户端）、标记文件 package-kind；换掉包名、一句话简介、硬依赖和推荐依赖
 *（都是纯终端包自己的，主包的一条不带），声明和同一形态的图形包冲突。
 *
 *   node scripts/linux/repack-terminal.mjs --out-dir <目录> --host <纯终端宿主> --tui <终端版客户端>
 *       [--deb <图形 deb>] [--rpm <图形 rpm>]
 *
 * 两个包至少给一个；新包放进 <目录>，文件名按包自己的包名、版本、修订号、架构取，标准输出一行一个新包的路径。
 * 给进来的包必须已经带着修订号（出包脚本里排在补修订号之后）；必须排在 GPG 签名之前，签名是对整个文件算的。
 * deb 要 dpkg-deb；rpm 要 rpm、rpm2cpio、cpio、rpmbuild。新包打出来以后已经和「主包减去该去掉的、加上该加的」
 * 逐项对过，对不上不留文件；别的要求（包名、依赖、冲突声明、程序链了什么……）由 check-package.mjs --flavor terminal 查。出包脚本按 STABLEDGE_LINUX_TERMINAL_PACKAGES 决定跑不跑这一步，
 * 也可以单独拿现成的包来跑。
 */
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { CHECK_EXIT, HOST_PROGRAM, PKG_KIND, TUI_PROGRAM } from "./package-constants.mjs";
import { buildTerminalDeb } from "./terminal-deb.mjs";
import { REPACK_OPTION } from "./terminal-packages.mjs";
import { buildTerminalRpm } from "./terminal-rpm.mjs";

const LOG_PREFIX = "[repack-terminal]";
const USAGE = `用法：repack-terminal.mjs --${REPACK_OPTION.OUT_DIR} <目录> --${REPACK_OPTION.HOST} <文件> --${REPACK_OPTION.TUI} <文件> [--${REPACK_OPTION.DEB} <文件>] [--${REPACK_OPTION.RPM} <文件>]`;
const MS_PER_SECOND = 1000;

class UsageError extends Error {}

const BUILDERS = [
  [
    PKG_KIND.DEB,
    REPACK_OPTION.DEB,
    (mainDeb, outDir, programs) => buildTerminalDeb({ mainDeb, outDir, programs }),
  ],
  [
    PKG_KIND.RPM,
    REPACK_OPTION.RPM,
    (mainRpm, outDir, programs) => buildTerminalRpm({ mainRpm, outDir, programs }),
  ],
];

function parseCli(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        [REPACK_OPTION.DEB]: { type: "string" },
        [REPACK_OPTION.RPM]: { type: "string" },
        [REPACK_OPTION.OUT_DIR]: { type: "string" },
        [REPACK_OPTION.HOST]: { type: "string" },
        [REPACK_OPTION.TUI]: { type: "string" },
        [REPACK_OPTION.HELP]: { type: "boolean", default: false },
      },
    }));
  } catch (err) {
    throw new UsageError(err.message);
  }
  if (values[REPACK_OPTION.HELP]) return values;
  for (const option of [REPACK_OPTION.OUT_DIR, REPACK_OPTION.HOST, REPACK_OPTION.TUI]) {
    if (!values[option]) throw new UsageError(`要给 --${option}`);
  }
  if (BUILDERS.every(([, option]) => values[option] === undefined)) {
    throw new UsageError(`--${REPACK_OPTION.DEB} 和 --${REPACK_OPTION.RPM} 至少给一个`);
  }
  return values;
}

async function main() {
  const cli = parseCli(process.argv.slice(2));
  if (cli[REPACK_OPTION.HELP]) {
    console.log(USAGE);
    return;
  }
  const outDir = path.resolve(cli[REPACK_OPTION.OUT_DIR]);
  const programs = {
    [HOST_PROGRAM]: path.resolve(cli[REPACK_OPTION.HOST]),
    [TUI_PROGRAM]: path.resolve(cli[REPACK_OPTION.TUI]),
  };
  for (const [kind, option, build] of BUILDERS) {
    const source = cli[option];
    if (source === undefined) continue;
    const started = Date.now();
    let done;
    try {
      done = await build(path.resolve(source), outDir, programs);
    } catch (err) {
      throw new Error(`${kind}（${source}）：${err.message}`, { cause: err });
    }
    const seconds = ((Date.now() - started) / MS_PER_SECOND).toFixed(1);
    const dropped = done.removed.map((entry) => entry.path).join(" ");
    const added = done.added.map((entry) => entry.path).join(" ");
    console.error(
      `${LOG_PREFIX} ${kind}：共 ${done.kept} 个条目，去掉 ${done.removed.length} 个（${dropped}），加上 ${done.added.length} 个（${added}），用时 ${seconds} 秒`,
    );
    console.log(done.file);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (err) {
    console.error(`${LOG_PREFIX} ${err.message}`);
    if (err instanceof UsageError) console.error(USAGE);
    process.exitCode = err instanceof UsageError ? CHECK_EXIT.USAGE : CHECK_EXIT.FAILED;
  }
}
