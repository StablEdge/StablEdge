#!/usr/bin/env node
/**
 * 冻结后的辅助程序冒烟：扮演宿主，用管道起它，等到 hello 和 ready（这个形态要用的路由都 import 过了、组件都起来了），
 * 再关掉它的标准输入，等它自己收尾退出。为什么、怎样算过，见 sidecar-smoke-core.mjs。
 *
 *   node scripts/linux/sidecar-smoke.mjs --binary <冻结出来的 agent-sidecar> --flavor release|me
 *
 * 出包时 build-packages.mjs 在「冻结两个辅助程序」那一步末尾跑，起不来就让出包失败；装好的包也能这样跑一次
 * （--binary /usr/lib/<包名>/<包名>-agent-sidecar）。整个过程用一个临时目录当家目录，跑完删掉。
 * 它和它起的进程放在一个新的进程组里：超时、出错时整组杀掉；正常退出以后组里还有活着的进程也算失败。
 *
 * 退出码：0 通过，1 没通过，2 参数错误。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { CHECK_EXIT } from "./package-constants.mjs";
import {
  FrameReader,
  Handshake,
  KIND,
  SIDECAR_FLAVOR,
  SMOKE_TIMEOUT_MS,
  smokeEnv,
} from "./sidecar-smoke-core.mjs";

const LOG_PREFIX = "[sidecar-smoke]";
const EXIT = { ...CHECK_EXIT };
const OPTION = { BINARY: "binary", FLAVOR: "flavor", HELP: "help" };
const FLAVORS = Object.values(SIDECAR_FLAVOR).join("|");
const USAGE = `用法：node scripts/linux/sidecar-smoke.mjs --${OPTION.BINARY} <agent-sidecar> --${OPTION.FLAVOR} ${FLAVORS}`;
/** 失败时把辅助程序标准错误的最后这么多字节打出来（它的报错，比如 ModuleNotFoundError，在这里）。 */
const STDERR_TAIL_BYTES = 16 * 1024;
const MS_PER_SECOND = 1000;
const POSIX = process.platform !== "win32";
const STAGE_TEXT = { [KIND.HELLO]: "hello", [KIND.READY]: "ready", [KIND.NOTE]: "组件补报" };

class SmokeError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const seconds = (ms) => (ms / MS_PER_SECOND).toFixed(1);

/** 整个进程组还有没有活着的（只在 POSIX 上能查）。 */
function groupAlive(pid) {
  if (!POSIX) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killGroup(child) {
  try {
    if (POSIX) process.kill(-child.pid, "SIGKILL");
    else child.kill("SIGKILL");
  } catch {
    // 已经没了。
  }
}

/**
 * 起一次、走一遍握手。command、args 是要起的程序（出包时就是冻结出来的那个文件，单测里换成假的辅助程序）。
 * 返回 { helloMs, readyMs, exitMs, components }；没通过时抛 Error，消息里带着辅助程序标准错误的末尾。
 */
export function runSmoke({ command, args = [], env, flavor, timeouts = SMOKE_TIMEOUT_MS }) {
  const handshake = new Handshake(flavor);
  const reader = new FrameReader();
  const startMs = Date.now();
  const marks = {};
  let stderr = Buffer.alloc(0);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ["pipe", "pipe", "pipe"], detached: POSIX });
    let timer = null;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        killGroup(child);
        const tail = stderr.toString("utf8").trim();
        reject(new Error(tail ? `${error}\n辅助程序标准错误的最后几行：\n${tail}` : error));
      } else resolve(value);
    };
    const arm = (ms, what) => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(`等${what}超过 ${seconds(ms)} 秒`), ms);
    };
    // 等的是管道全关（close）：它自己退了、它起的进程还占着管道时，分开说。
    const armExit = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const exited = child.exitCode !== null || child.signalCode !== null;
        finish(
          exited
            ? "它退出了，可它起的进程还占着管道没退（同一进程组）"
            : `关管道以后 ${seconds(timeouts.EXIT)} 秒还没退出`,
        );
      }, timeouts.EXIT);
    };
    const stageTimeout = () =>
      ({
        [KIND.HELLO]: timeouts.HELLO,
        [KIND.READY]: timeouts.READY,
        [KIND.NOTE]: timeouts.LATE_COMPONENTS,
      })[handshake.stage];
    arm(stageTimeout(), STAGE_TEXT[handshake.stage]);

    child.on("error", (err) => finish(`起不来：${err.message}`));
    child.stderr.on("data", (chunk) => {
      stderr = Buffer.concat([stderr, chunk]);
      if (stderr.length > STDERR_TAIL_BYTES) stderr = stderr.subarray(-STDERR_TAIL_BYTES);
    });
    // 关管道以后它照常收尾；这一端早于它退出被关掉不算它的错。
    child.stdin.on("error", () => {});
    child.stdout.on("data", (chunk) => {
      if (marks.done) return;
      let frames;
      try {
        frames = reader.push(chunk);
      } catch (err) {
        finish(`管道上的帧不对：${err.message}`);
        return;
      }
      for (const frame of frames) {
        const before = handshake.stage;
        handshake.onFrame(frame);
        if (handshake.error) {
          finish(handshake.error);
          return;
        }
        if (before === KIND.HELLO && handshake.stage !== KIND.HELLO) marks.hello = Date.now();
        if (handshake.done) {
          marks.done = Date.now();
          marks.ready ??= marks.done;
          armExit();
          child.stdin.end();
          return;
        }
        if (before === KIND.READY && handshake.stage === KIND.NOTE) marks.ready = Date.now();
        if (handshake.stage !== before) arm(stageTimeout(), STAGE_TEXT[handshake.stage]);
      }
    });
    // close 而不是 exit：exit 可能先于标准错误的最后几块到，崩溃时的报错就收不全了。
    child.on("close", (code, signal) => {
      if (!marks.done) {
        const how = signal ? `被信号 ${signal} 结束` : `退出码 ${code}`;
        const half = reader.partial ? "，最后一帧只写了一半" : "";
        finish(`还没等到${STAGE_TEXT[handshake.stage]}就退出了（${how}${half}）`);
        return;
      }
      if (code !== 0 || signal) {
        finish(`关管道以后没有正常退出（${signal ? `信号 ${signal}` : `退出码 ${code}`}）`);
        return;
      }
      if (groupAlive(child.pid)) {
        finish("它退出了，可它起的进程还有活着的（同一进程组）");
        return;
      }
      finish(null, {
        helloMs: marks.hello - startMs,
        readyMs: marks.ready - startMs,
        exitMs: Date.now() - marks.done,
        components: handshake.components,
      });
    });
  });
}

function parseCli(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        [OPTION.BINARY]: { type: "string" },
        [OPTION.FLAVOR]: { type: "string" },
        [OPTION.HELP]: { type: "boolean", default: false },
      },
    }));
  } catch (err) {
    throw new SmokeError(EXIT.USAGE, err.message);
  }
  if (values[OPTION.HELP]) return { help: true };
  const binary = values[OPTION.BINARY];
  const flavor = values[OPTION.FLAVOR];
  if (!binary) throw new SmokeError(EXIT.USAGE, `要给 --${OPTION.BINARY}`);
  if (!Object.values(SIDECAR_FLAVOR).includes(flavor)) {
    throw new SmokeError(EXIT.USAGE, `--${OPTION.FLAVOR} 只认 ${FLAVORS}`);
  }
  return { help: false, binary: path.resolve(binary), flavor };
}

async function main(argv) {
  const cli = parseCli(argv);
  if (cli.help) {
    console.log(USAGE);
    return;
  }
  if (!fs.existsSync(cli.binary)) throw new SmokeError(EXIT.FAILED, `没有 ${cli.binary}`);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sidecar-smoke-"));
  try {
    const { env, dirs } = smokeEnv({ root, flavor: cli.flavor, basePath: process.env.PATH ?? "" });
    for (const dir of dirs) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    console.log(`${LOG_PREFIX} 起 ${cli.binary}（形态 ${cli.flavor}）`);
    let result;
    try {
      result = await runSmoke({ command: cli.binary, env, flavor: cli.flavor });
    } catch (err) {
      throw new SmokeError(EXIT.FAILED, err.message);
    }
    const parts = result.components.length > 0 ? result.components.join("；") : "没有登记组件";
    console.log(
      `${LOG_PREFIX} 通过：hello ${seconds(result.helloMs)} 秒，ready ${seconds(result.readyMs)} 秒，` +
        `关管道后 ${seconds(result.exitMs)} 秒正常退出；组件：${parts}`,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((err) => {
    if (!(err instanceof SmokeError)) throw err;
    console.error(`${LOG_PREFIX} 失败：${err.message}`);
    if (err.code === EXIT.USAGE) console.error(USAGE);
    process.exitCode = err.code;
  });
}
