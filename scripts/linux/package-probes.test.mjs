/**
 * 装后要真跑的几样（连接器自检、辅助程序启动、终端集成、主程序起一次、沙箱启动器自检报的接口代数，
 * 包里带了更新安装小程序时再加它拒绝一次）的判定，以及它们照抄的那几处写法有没有和原出处走散。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  LAUNCHER_CRATE,
  LAUNCHER_PROTO_SOURCE,
  REQUIRED_PROTO_SOURCE,
  rustU32Constant,
} from "./build-sandbox-launcher.mjs";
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
  COMMAND_DONE_PREFIX,
  CONNECTOR_SELF_CHECK_FLAG,
  LAUNCHER_PROBE_SUBCOMMAND,
  MAIN_STARTED_MARK,
  NO_DISPLAY_MARK,
  NODE_EVAL_CHECK,
  NODE_EVAL_OK,
  PYTHON_IMPORT_CHECK,
  PYTHON_IMPORT_OK,
  REQUIRED_LAUNCHER_PROTO,
  SHELL_INTERACTIVE_FLAG,
  SHELL_RCFILE_FLAG,
  behaviourProbes,
  commandDoneSeen,
  launcherProto,
  launcherProtoLine,
  selfCheckPassed,
} from "./package-probes.mjs";
import { HELPER_REFUSAL_EXIT, HELPER_REFUSAL_LINE } from "./package-update-helper.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (file) => fs.readFileSync(path.join(REPO_ROOT, file), "utf-8");
const INTEGRATION_SCRIPT = "src-tauri/resources/terminal/bash-integration.sh";
/** 主程序冷启动的代码所在的目录；「起来了」那行日志在这里面的某个文件里打。 */
const LIFECYCLE_DIR = "src-tauri/src/app_lifecycle";
/** 没有显示时那句说明所在的文件。 */
const NO_DISPLAY_SOURCE = "src-tauri/src/lib.rs";
const RUST_SOURCE_SUFFIX = ".rs";
const ROOT = "/x";
const SHELL_TIMEOUT_MS = 30_000;
const ALL_PROBES = behaviourProbes(ROOT);
const [CONNECTOR, SIDECAR, SHELL, MAIN, LAUNCHER, UPDATE_HELPER, PYTHON, NODE] = ALL_PROBES;

test("连接器自检：要有一行 ok 为 true 的 JSON，前后夹着别的输出不影响", () => {
  assert.ok(selfCheckPassed('{"ok": true, "problems": []}'));
  assert.ok(selfCheckPassed('warming up\r\n{"ok": true, "problems": []}\nsome warning'));
  assert.ok(!selfCheckPassed('{"ok": false, "problems": ["missing module: lark"]}'));
  assert.ok(!selfCheckPassed('{"ok": "true"}'));
  assert.ok(!selfCheckPassed("ok: true"));
  assert.ok(!selfCheckPassed("null\n123\n"));
  assert.ok(!selfCheckPassed(""));
});

test("三样各自怎么跑：程序在给定的根目录下找，bash 用系统的", () => {
  assert.equal(CONNECTOR.command, `${ROOT}${CONNECTOR_PROGRAM}`);
  assert.deepEqual(CONNECTOR.args, [CONNECTOR_SELF_CHECK_FLAG]);
  assert.equal(SIDECAR.command, `${ROOT}${SIDECAR_PROGRAM}`);
  assert.ok(SIDECAR.passed("usage: stabledge-agent-sidecar [-h] [--port PORT]"));
  assert.ok(!SIDECAR.passed("error while loading shared libraries: libpython3.12.so.1.0"));
  assert.equal(SHELL.command, "bash");
  assert.deepEqual(SHELL.args, [
    SHELL_RCFILE_FLAG,
    `${ROOT}${TERMINAL_INTEGRATION_SCRIPT}`,
    SHELL_INTERACTIVE_FLAG,
  ]);
  assert.ok(SHELL.label.includes(TERMINAL_INTEGRATION_SCRIPT) && !SHELL.label.includes(ROOT));
  assert.equal(behaviourProbes("/")[0].command, CONNECTOR_PROGRAM);
});

test("不带图形主程序的包型（纯终端包）不起主程序，别的照跑", () => {
  const withoutMain = behaviourProbes(ROOT, [SANDBOX_PROGRAM]);
  assert.deepEqual(
    withoutMain.map((probe) => probe.label),
    ALL_PROBES.filter((probe) => probe !== MAIN).map((probe) => probe.label),
  );
  assert.equal(behaviourProbes(ROOT, [MAIN_PROGRAM]).length, ALL_PROBES.length);
});

test("主程序不给显示环境起一次：只看走没走到自己的第一行日志，不看退出码", () => {
  assert.equal(MAIN.command, `${ROOT}${MAIN_PROGRAM}`);
  assert.deepEqual(MAIN.args, []);
  assert.equal(MAIN.exitIgnored, true);
  assert.ok([CONNECTOR, SIDECAR, SHELL].every((probe) => probe.exitIgnored === undefined));
  // 0.4.6-3 起：没有显示就打一句说明、退出 1，不建应用。
  assert.ok(MAIN.passed(`exit=1 ${NO_DISPLAY_MARK} (DISPLAY / WAYLAND_DISPLAY is not set).`));
  assert.ok(read(NO_DISPLAY_SOURCE).includes(`"${NO_DISPLAY_MARK} (`));
  // 11-21 实测的输出：打完这一行，在初始化界面库时退出，退出码 101。
  const reached = `exit=101 2026-11-20T16:04:11.680424Z  INFO agent_desktop::app_lifecycle: ${MAIN_STARTED_MARK}`;
  assert.ok(MAIN.passed(`${reached}\n[stabledge::crash] host panic captured to /tmp/x.log`));
  // 系统里的库缺符号（同一天拿空壳的声卡库顶替真库实测）：加载阶段就退了，退出码 127，轮不到程序自己打日志。
  const lookup = `${MAIN_PROGRAM}: symbol lookup error: ${MAIN_PROGRAM}: undefined symbol: snd_pcm_readi, version ALSA_0.9`;
  assert.ok(!MAIN.passed(`exit=127 ${lookup}`));
  assert.ok(!MAIN.passed(""));
  // 只钉「启动代码里有且只有一处打这行日志」，不钉它在哪个文件、后面跟分号还是逗号：
  // 主线后来把它从 mod.rs 挪进了启动步骤表（startup_steps.rs，提交 6f6f2d5d6），字样和「早于界面库初始化」都没变。
  const lifecycle = fs
    .readdirSync(path.join(REPO_ROOT, LIFECYCLE_DIR))
    .filter((name) => name.endsWith(RUST_SOURCE_SUFFIX))
    .map((name) => read(`${LIFECYCLE_DIR}/${name}`))
    .join("\n");
  assert.equal(lifecycle.split(`tracing::info!("${MAIN_STARTED_MARK}")`).length, 2);
});

test("沙箱启动器自检：只看报的接口代数够不够，不看退出码；没报、报的不是纯数字都按 0 算", () => {
  assert.equal(LAUNCHER.command, `${ROOT}${SANDBOX_PROGRAM}`);
  assert.deepEqual(LAUNCHER.args, [LAUNCHER_PROBE_SUBCOMMAND]);
  assert.equal(LAUNCHER.exitIgnored, true);
  // 报告的样子取自 11-21 在容器里对第八轮包内启动器实跑的输出（那一版还没有 proto 这一行）。
  const head = ["probe_version=1", "launcher_version=0.4.5"];
  const tail = ["usable=no", "reason=SBX_BWRAP_NOT_FOUND", "selftest=skipped"];
  const report = (protoLine) =>
    [...head, protoLine, ...tail].filter((line) => line !== null).join("\n");
  const enough = `proto=${REQUIRED_LAUNCHER_PROTO}`;
  assert.ok(LAUNCHER.passed(report(enough)));
  assert.ok(LAUNCHER.passed(report(`proto=${REQUIRED_LAUNCHER_PROTO + 1}`)));
  // 沙箱在这台机器上建不起来时退出码是 1，收集输出的地方会在第一行前面加 exit=1；报告照样要认。
  assert.ok(LAUNCHER.passed(`exit=1 ${report(enough)}`));
  assert.ok(LAUNCHER.passed(`exit=1 ${enough}\nusable=no`));
  assert.ok(LAUNCHER.passed(report(`${enough} \r`)));
  // 加这一行之前的启动器：报告里没有 proto。
  assert.ok(!LAUNCHER.passed(report(null)));
  assert.equal(LAUNCHER.shown(report(null)), "没有 proto 这一行");
  assert.equal(LAUNCHER.shown(`exit=1 ${report("proto=0")}`), "proto=0");
  const tooOld = ["proto=0", "proto=", "proto=+1", "proto=1x", "proto =1", "xproto=5"];
  for (const line of [...tooOld, "proto=0\nproto=5"]) {
    assert.ok(!LAUNCHER.passed(report(line)), line);
  }
  // 参数不认、自检没跑成（退出码 125）时没有报告。
  assert.ok(!LAUNCHER.passed("exit=125 stabledge-sandbox: SBX_USAGE: unknown subcommand"));
  assert.ok(!LAUNCHER.passed(""));
  assert.equal(launcherProto(report("proto=12")), 12);
  assert.equal(launcherProto(report(null)), 0);
  assert.equal(launcherProtoLine(report("proto=abc")), "proto=abc");
});

test("更新安装小程序：不带参数跑一次，要有那一行拒绝；只有它是「包里没带就不跑」的", () => {
  assert.equal(ALL_PROBES.length, 8);
  assert.equal(UPDATE_HELPER.command, `${ROOT}${UPDATE_HELPER_PROGRAM}`);
  assert.deepEqual(UPDATE_HELPER.args, []);
  // 拒绝时退出码不是 0，收集输出的地方会在前面加 exit=……，标准错误上那句原因跟在后面。
  assert.equal(UPDATE_HELPER.exitIgnored, true);
  const refused = `exit=${HELPER_REFUSAL_EXIT} ${HELPER_REFUSAL_LINE}\nstabledge-update-helper: bad_request: x`;
  assert.ok(UPDATE_HELPER.passed(refused));
  assert.ok(!UPDATE_HELPER.passed(`exit=127 ${ROOT}${UPDATE_HELPER_PROGRAM}: cannot execute`));
  assert.ok(!UPDATE_HELPER.passed(""));
  assert.equal(UPDATE_HELPER.shown(refused), refused);
  assert.deepEqual(
    ALL_PROBES.filter((probe) => probe.optional === true),
    [UPDATE_HELPER],
  );
});

test("瘦身以后的冒烟：Python 导得进 ssl、sqlite3、ctypes，node 执行得了一段脚本；要看退出码", () => {
  assert.equal(PYTHON.command, `${ROOT}${BUNDLED_PROGRAM.PYTHON3}`);
  assert.deepEqual(PYTHON.args, ["-c", PYTHON_IMPORT_CHECK]);
  assert.ok(PYTHON_IMPORT_CHECK.includes("import ssl, sqlite3, ctypes"));
  assert.ok(PYTHON.passed(`${PYTHON_IMPORT_OK}\n`));
  assert.ok(!PYTHON.passed("ImportError: libpython3.12.so.1.0: cannot open shared object file"));
  assert.equal(NODE.command, `${ROOT}${BUNDLED_PROGRAM.NODE}`);
  assert.deepEqual(NODE.args, ["-e", NODE_EVAL_CHECK]);
  // 要的输出不在脚本字面里：只回显脚本的东西过不了。
  assert.ok(!NODE_EVAL_CHECK.includes(NODE_EVAL_OK));
  assert.ok(NODE.passed(NODE_EVAL_OK));
  assert.ok(!NODE.passed(NODE_EVAL_CHECK));
  for (const probe of [PYTHON, NODE]) {
    assert.equal(probe.exitIgnored, undefined);
    assert.equal(probe.optional, undefined);
  }
  // 纯终端包照样跑这两条。
  const labels = behaviourProbes(ROOT, [SANDBOX_PROGRAM]).map((probe) => probe.label);
  assert.ok(labels.includes(PYTHON.label) && labels.includes(NODE.label));
});

test("启动器那一项照抄的和原出处一致：自检子命令、报告里的键、主程序要求的代数", () => {
  const launcherMain = read(`${LAUNCHER_CRATE}/src/main.rs`);
  assert.ok(launcherMain.includes(`Some("${LAUNCHER_PROBE_SUBCOMMAND}") =>`));
  const reportLine = `("proto", ${LAUNCHER_PROTO_SOURCE.name}.to_string())`;
  assert.ok(read(LAUNCHER_PROTO_SOURCE.file).includes(reportLine));
  // 主程序提高要求而这里没跟着改，或者那个常量挪了、读不出来，这条都不过。
  assert.equal(
    REQUIRED_LAUNCHER_PROTO,
    rustU32Constant(read(REQUIRED_PROTO_SOURCE.file), REQUIRED_PROTO_SOURCE.name),
  );
});

test("照抄的写法和原出处一致：自检参数、起 bash 的参数、脚本位置、结束标记", () => {
  const selfCheck = read("python/connector_app/self_check.py");
  assert.ok(selfCheck.includes(`SELF_CHECK_FLAG = "${CONNECTOR_SELF_CHECK_FLAG}"`));
  const shellIntegration = read("src-tauri/src/terminal/shell_integration.rs");
  for (const flag of [SHELL_RCFILE_FLAG, SHELL_INTERACTIVE_FLAG]) {
    assert.ok(shellIntegration.includes(`"${flag}".into()`), flag);
  }
  const relative = /BASH_INTEGRATION_RELATIVE_PATH: &str = "([^"]+)"/.exec(
    read("src-tauri/src/terminal/constants.rs"),
  );
  assert.ok(relative && TERMINAL_INTEGRATION_SCRIPT.endsWith(`/${relative[1]}`));
  assert.ok(INTEGRATION_SCRIPT.endsWith(`/${relative[1]}`));
  // 脚本里是 printf 的写法（\033、\a），这里比的是去掉转义字符后的那段固定文字。
  const visible = COMMAND_DONE_PREFIX.replace(/[^\x20-\x7e]/g, "");
  assert.ok(visible.length > 0 && read(INTEGRATION_SCRIPT).includes(visible));
});

test("结束标记：只认退出码 0 的那一条", () => {
  assert.ok(commandDoneSeen(`$ ${COMMAND_DONE_PREFIX}0\u0007$ `));
  assert.ok(!commandDoneSeen(`${COMMAND_DONE_PREFIX}1\u0007`));
  assert.ok(!commandDoneSeen(`${COMMAND_DONE_PREFIX}0`));
  assert.ok(!commandDoneSeen(""));
});

test("真的用仓库里的集成脚本开一次 bash：跑完一条命令能看到结束标记", (t) => {
  if (process.platform !== "linux") {
    t.skip("只在 Linux 上执行 bash");
    return;
  }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "package-probes-test-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const packaged = `${ROOT}${TERMINAL_INTEGRATION_SCRIPT}`;
  const inRepo = path.join(REPO_ROOT, INTEGRATION_SCRIPT);
  const args = SHELL.args.map((arg) => (arg === packaged ? inRepo : arg));
  const result = spawnSync(SHELL.command, args, {
    encoding: "utf-8",
    env: { PATH: process.env.PATH, HOME: home },
    input: SHELL.input,
    timeout: SHELL_TIMEOUT_MS,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(SHELL.passed(result.stdout), JSON.stringify(result.stdout));
});
