/**
 * 装好的包上除了问版本还要真跑一次的东西（主程序、连接器、辅助程序、终端集成、沙箱启动器的自检）：程序在包里、
 * 也答得出版本，不等于用得起来（11-20 的辅助程序在 Ubuntu 22.04 上就是一启动缺 glibc 符号）。
 * 这里只有「怎么跑、怎样算过」，不起进程；执行在 check-package.mjs。
 */
import path from "node:path";

import {
  BUNDLED_PROGRAM,
  CONNECTOR_PROGRAM,
  MAIN_PROGRAM,
  SANDBOX_PROGRAM,
  SIDECAR_PROGRAM,
  TERMINAL_INTEGRATION_SCRIPT,
  UPDATE_HELPER_PROGRAM,
} from "./package-constants.mjs";
import {
  HELPER_REFUSAL_ARGS,
  HELPER_REFUSAL_LINE,
  helperRefused,
} from "./package-update-helper.mjs";
import { LINE_FEED } from "./runtimes-constants.mjs";

/** 和 python/connector_app/self_check.py 的 SELF_CHECK_FLAG 同值（测试里比对）。 */
export const CONNECTOR_SELF_CHECK_FLAG = "--self-check";
const SIDECAR_HELP_FLAG = "--help";
/** 帮助文字的开头：打得出来说明冻结包里的解释器、标准库和入口模块的依赖都加载起来了。 */
const USAGE_MARK = "usage:";
const SHELL = "bash";
/** 主程序开终端时就是这样起 bash 的（src-tauri/src/terminal/shell_integration.rs）。 */
export const SHELL_RCFILE_FLAG = "--rcfile";
export const SHELL_INTERACTIVE_FLAG = "-i";
const shellArgs = (script) => [SHELL_RCFILE_FLAG, script, SHELL_INTERACTIVE_FLAG];
const SUCCEEDING_COMMAND = "true";
/** 跑一条成功的命令再退出：集成脚本生效的话，回到提示符时会报出这条命令的结束标记。 */
const SHELL_INPUT = [SUCCEEDING_COMMAND, "exit", ""].join(LINE_FEED);
/** 结束标记：ESC ] 633 ; D ; stabledge ; 退出码 BEL（格式见 terminal/command_marker.rs）。 */
export const COMMAND_DONE_PREFIX = "\u001b]633;D;stabledge;";
const COMMAND_DONE_SUFFIX = "\u0007";
const SUCCESS_EXIT_CODE = "0";
const COMMAND_DONE_OK = `${COMMAND_DONE_PREFIX}${SUCCESS_EXIT_CODE}${COMMAND_DONE_SUFFIX}`;
/** 主程序进到自己的代码后打的第一行日志（src-tauri/src/app_lifecycle/mod.rs，测试里比对）。 */
export const MAIN_STARTED_MARK = "Starting StablEdge...";
/**
 * 没有显示环境时主程序不建应用、打的那句说明的开头（src-tauri/src/lib.rs 的 NO_DISPLAY_MESSAGE，测试里比对）。
 * 打得出来就说明进了 main：发布版链接时符号全部当场解析，系统库缺符号在加载阶段就退了。
 */
export const NO_DISPLAY_MARK = "stabledge: no graphical display";
/** 启动器的自检子命令（src-tauri/sandbox-launcher/src/main.rs，测试里比对）。 */
export const LAUNCHER_PROBE_SUBCOMMAND = "probe";
/**
 * 主程序要求启动器的接口代数至少是几，和 src-tauri/src/security/sandbox/linux_probe.rs 的
 * REQUIRED_LAUNCHER_PROTO 同值（测试里比对）。抄一份在这里而不去读源码：这个检查要能只带着本目录
 * 拷到测试机上跑。
 */
export const REQUIRED_LAUNCHER_PROTO = 2;
const PROTO_UNREPORTED = 0;
/** 自检报告里的那一行。不可用时退出码不是 0，收集输出的地方会在第一行前面加一段 `exit=<码> `，这里让过它。 */
const PROTO_LINE = /^(?:exit=\S+ )?(proto=.*)$/m;
const PROTO_VALUE = /^proto=(\d+)$/;

/** 自检报告里写接口代数的那一行（去掉行尾空白），没有就是 null。 */
export function launcherProtoLine(output) {
  return PROTO_LINE.exec(String(output))?.[1].trimEnd() ?? null;
}

/** 和主程序同一个读法：没有这一行、值不是纯数字，都按 0 算。 */
export function launcherProto(output) {
  const digits = PROTO_VALUE.exec(launcherProtoLine(output) ?? "")?.[1];
  return digits === undefined ? PROTO_UNREPORTED : Number(digits);
}

/**
 * 瘦身-8、9 以后的冒烟：内置 Python 去掉了解释器的共享库，node 去掉了符号表，只问版本证明不了靠共享库、
 * 靠 C 扩展的那几块还能用。打出这一行才算过：导入失败时只有报错。
 */
export const PYTHON_IMPORT_CHECK = "import ssl, sqlite3, ctypes; print('stabledge-python-ok')";
export const PYTHON_IMPORT_OK = "stabledge-python-ok";
export const NODE_EVAL_CHECK = "console.log('stabledge-node-' + (1 + 1))";
export const NODE_EVAL_OK = "stabledge-node-2";

/** 连接器自检的输出里有没有一行 {"ok": true}：不认识这个参数的程序也会以 0 退出，只看退出码不够。 */
export function selfCheckPassed(output) {
  return String(output)
    .split(/\r?\n/)
    .some((line) => {
      try {
        return JSON.parse(line)?.ok === true;
      } catch {
        return false;
      }
    });
}

export function commandDoneSeen(output) {
  return String(output).includes(COMMAND_DONE_OK);
}

/**
 * root 是包装到的根目录（真装的是 /，解包查看的是解包目录）。
 * exitIgnored 为真的只看输出、不看退出码。shown 是不合格时拿输出里的哪一段给人看，不给就是第一行。
 * optional 为真的是只有一部分包才带的程序：程序不在就不跑，也不算不合格。
 * binPrograms 是这种包型 /usr/bin 下该有的程序（package-flavor.mjs 的 spec.binPrograms）：不带图形主程序的包型
 *（纯终端包）不起主程序；它的宿主、客户端在 check-package.mjs 里问版本。不给就按带主程序算。
 */
export function behaviourProbes(root, binPrograms = [MAIN_PROGRAM]) {
  const at = (file) => path.posix.join(root, file);
  const probes = [
    {
      label: `${CONNECTOR_PROGRAM} ${CONNECTOR_SELF_CHECK_FLAG}`,
      command: at(CONNECTOR_PROGRAM),
      args: [CONNECTOR_SELF_CHECK_FLAG],
      passed: selfCheckPassed,
      want: '一行 {"ok": true}',
    },
    {
      label: `${SIDECAR_PROGRAM} ${SIDECAR_HELP_FLAG}`,
      command: at(SIDECAR_PROGRAM),
      args: [SIDECAR_HELP_FLAG],
      passed: (output) => String(output).includes(USAGE_MARK),
      want: "帮助文字",
    },
    {
      label: [SHELL, ...shellArgs(TERMINAL_INTEGRATION_SCRIPT)].join(" "),
      command: SHELL,
      args: shellArgs(at(TERMINAL_INTEGRATION_SCRIPT)),
      input: SHELL_INPUT,
      passed: commandDoneSeen,
      want: "命令结束标记",
    },
    {
      // 只装了包、别的什么都没装的时候就起一次主程序。检查给的环境里没有显示，它打一句说明就退出
      // （0.4.6-3 起；之前是打完第一行日志、在初始化界面库时崩溃），退出码不是 0。要看的是它进没进到自己的代码：
      // 系统里的库缺符号时（11-20 干净的 Ubuntu 24.04 上的声卡库）它在加载阶段就退了，两句都打不出来。
      // 环境里万一带了显示变量，它会照旧走到启动日志那一行，也算过。窗口开不开得出来不在这里查。
      label: `${MAIN_PROGRAM}（不给显示环境）`,
      command: at(MAIN_PROGRAM),
      args: [],
      passed: (output) =>
        String(output).includes(NO_DISPLAY_MARK) || String(output).includes(MAIN_STARTED_MARK),
      want: "没有显示的说明，或启动日志的第一行",
      exitIgnored: true,
    },
    {
      // 包里的启动器比主程序要求的旧时，主程序把沙箱判成不可用：包装得上、版本号也对，沙箱却用不了。
      // 只看它报的接口代数。沙箱在这台机器上建不建得起来（退出码、usable 那一行）取决于内核和 AppArmor，
      // 容器里多半建不了，不在这里查。
      label: `${SANDBOX_PROGRAM} ${LAUNCHER_PROBE_SUBCOMMAND}（只看接口代数）`,
      command: at(SANDBOX_PROGRAM),
      args: [LAUNCHER_PROBE_SUBCOMMAND],
      passed: (output) => launcherProto(output) >= REQUIRED_LAUNCHER_PROTO,
      want: `一行 proto=<数>，不低于 ${REQUIRED_LAUNCHER_PROTO}`,
      shown: (output) => launcherProtoLine(output) ?? "没有 proto 这一行",
      exitIgnored: true,
    },
    {
      // 只有带应用内更新的包才带它。不带参数、不经 pkexec 跑一次：它在核对身份和参数那一步就拒绝，还没加锁、
      // 没建目录，谁来跑都一样。要看的是它在这个系统上起得来、给宿主的结果是约定的写法。装不装得上新包不在这里查。
      label: `${UPDATE_HELPER_PROGRAM}（不带参数，应当拒绝）`,
      command: at(UPDATE_HELPER_PROGRAM),
      args: HELPER_REFUSAL_ARGS,
      passed: helperRefused,
      want: `一行 ${HELPER_REFUSAL_LINE}`,
      shown: (output) => String(output),
      exitIgnored: true,
      optional: true,
    },
    {
      label: `${BUNDLED_PROGRAM.PYTHON3} -c "${PYTHON_IMPORT_CHECK}"`,
      command: at(BUNDLED_PROGRAM.PYTHON3),
      args: ["-c", PYTHON_IMPORT_CHECK],
      passed: (output) => String(output).includes(PYTHON_IMPORT_OK),
      want: `一行 ${PYTHON_IMPORT_OK}`,
    },
    {
      label: `${BUNDLED_PROGRAM.NODE} -e "${NODE_EVAL_CHECK}"`,
      command: at(BUNDLED_PROGRAM.NODE),
      args: ["-e", NODE_EVAL_CHECK],
      passed: (output) => String(output).includes(NODE_EVAL_OK),
      want: `一行 ${NODE_EVAL_OK}`,
    },
  ];
  return binPrograms.includes(MAIN_PROGRAM)
    ? probes
    : probes.filter((probe) => probe.command !== at(MAIN_PROGRAM));
}
