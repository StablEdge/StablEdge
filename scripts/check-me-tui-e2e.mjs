#!/usr/bin/env node
// Me 终端版端到端自检：不登录 → 首次没有服务商 → 配一个模型（本地假 OpenAI 兼容服务，不用真 Key）
// → /models 能读到 → 终端版发一条消息拿到回复。
//
// 用法：node scripts/check-me-tui-e2e.mjs --dir <解压后的 Me 终端版包根>
//       node scripts/check-me-tui-e2e.mjs --host <宿主 exe> --client <stabledge-tui exe>
//   --host 可以是包里的 stabledge-host，也可以是装好的 Me 图形版主程序（两种都认 --tui-self-check）。
//   出包检查 check-tui-dist.mjs 对 Me 包自动跑这一项（runMeTuiE2e）。
//
// 隔离：宿主带 `--tui-self-check <隔离根>` 起（发行构建也认），数据根在系统临时目录下的隔离根里，
// 凭据库用 e2e 服务名（宿主 storage::data_root），不碰正式数据根；Key 用完经 me.key.delete 删掉，
// 隔离根整个删掉。宿主自检模式 60 秒后自己退（src-tauri/src/tui_bridge/self_check.rs），总预算按它定。
// 终端版走 `exec --no-spawn`，STABLEDGE_TUI_BRIDGE 指向隔离根里的桥文件，不会去连本机正在跑的宿主。

import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkMeUpdateHost } from "./check-me-update-host.mjs";

import {
  BridgeClient,
  bridgeFileIn,
  clientProtocolVersion,
  config,
  readBridgeFile,
  SELF_CHECK_DIR_PREFIX,
  SELF_CHECK_HOST_ARG,
  servesMeTerminal,
} from "./me-tui-e2e-bridge.mjs";
import {
  catalogKeyOf,
  configure,
  KEY_SLOT,
  PAGE,
  PROVIDER_ID,
  ROUTES,
} from "./me-tui-e2e-config.mjs";
import {
  describeRequests,
  FAKE_MODEL,
  FAKE_REPLY,
  sawChatCall,
  startFakeOpenAI,
} from "./me-tui-e2e-fake.mjs";
import { FLAVORS, ME } from "./tui-dist-flavor.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOG = "[check:me-tui-e2e]";
/** Me 的数据根目录名（形态表里的 dataDir，不另写一份）。 */
export const ME_DATA_DIR = FLAVORS[ME].dataDir;
/** 宿主自检模式最长活 60 秒；整套要在这之前做完。 */
export const TOTAL_BUDGET_MS = 55_000;
const BRIDGE_WAIT_MS = 20_000;
const CORE_READY_MS = 40_000;
const EXEC_TIMEOUT_S = 40;
const POLL_MS = 250;
/** 子进程去掉这些前缀的环境变量（同 check-tui-dist.mjs），免得本机调试设置把自检带偏。 */
const SANITIZED = ["STABLEDGE_TUI_", "STABLEDGE_E2E", "STABLEDGE_DEV"];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const exe = (name) => (process.platform === "win32" ? `${name}.exe` : name);
export const sanitizedEnv = (env) =>
  Object.fromEntries(
    Object.entries(env).filter(([k]) => !SANITIZED.some((p) => k.toUpperCase().startsWith(p))),
  );

async function until(what, ms, probe) {
  const deadline = Date.now() + ms;
  let last;
  while (Date.now() < deadline) {
    try {
      const got = await probe();
      if (got) return got;
    } catch (error) {
      if (error.fatal) throw error;
      last = error;
    }
    await sleep(POLL_MS);
  }
  throw new Error(`${what}：${ms} ms 内没等到${last ? `（最后一次：${last.message}）` : ""}`);
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
  } else {
    child.kill("SIGKILL");
  }
}

function runExec(clientExe, bridgeFile, model, cwd) {
  const args = ["exec", "--no-spawn", "-v", "--output", "jsonl", "--model", model];
  args.push("--timeout", String(EXEC_TIMEOUT_S), "--cwd", cwd, "--");
  args.push(`Reply with exactly: ${FAKE_REPLY}`);
  const env = { ...sanitizedEnv(process.env), STABLEDGE_TUI_BRIDGE: bridgeFile };
  // 必须异步起：假服务在本进程里，spawnSync 会把事件循环堵住，上游请求就没人应答了。
  return new Promise((resolve) => {
    const child = spawn(clientExe, args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env,
    });
    const out = { stdout: "", stderr: "", status: null, error: null };
    child.stdout.setEncoding("utf8").on("data", (s) => (out.stdout += s));
    child.stderr.setEncoding("utf8").on("data", (s) => (out.stderr += s));
    const timer = setTimeout(
      () => {
        out.error = new Error(`exec 超过 ${EXEC_TIMEOUT_S + 5} 秒没退出`);
        killTree(child);
      },
      (EXEC_TIMEOUT_S + 5) * 1000,
    );
    child.on("error", (error) => (out.error = error));
    child.on("close", (code) => {
      clearTimeout(timer);
      out.status = code;
      resolve(out);
    });
  });
}

/**
 * 跑一遍。`hostExe` 宿主，`clientExe` 终端版客户端。返回步骤记录；任何一步不对就抛错（已收尾）。
 */
export async function runMeTuiE2e({
  hostExe,
  clientExe,
  repo = REPO,
  log = console.log,
  keep = false,
}) {
  for (const file of [hostExe, clientExe])
    if (!fs.existsSync(file)) throw new Error(`没找到 ${file}`);
  checkMeUpdateHost(fs.readFileSync(hostExe));
  const started = Date.now();
  const steps = [];
  const step = (text) => {
    steps.push({ text, ms: Date.now() - started });
    log(`${LOG} ${String(Date.now() - started).padStart(6)} ms · ${text}`);
  };
  const root = path.join(os.tmpdir(), `${SELF_CHECK_DIR_PREFIX}e2e-${process.pid}-${Date.now()}`);
  fs.mkdirSync(root);
  const work = path.join(root, "work");
  fs.mkdirSync(work);
  const fake = await startFakeOpenAI();
  const secret = `sk-se-e2e-${crypto.randomBytes(12).toString("hex")}`;
  let stderr = "";
  const host = spawn(hostExe, [SELF_CHECK_HOST_ARG, root], {
    windowsHide: true,
    stdio: ["ignore", "ignore", "pipe"],
    env: sanitizedEnv(process.env),
  });
  host.stderr.on("data", (chunk) => (stderr = (stderr + chunk).slice(-4000)));
  let client;
  let keyWritten = false;
  try {
    const bridgeFile = bridgeFileIn(root, ME_DATA_DIR);
    const file = await until("宿主写出桥文件", BRIDGE_WAIT_MS, () => {
      if (host.exitCode !== null)
        throw Object.assign(new Error(`宿主提前退出（${host.exitCode}）`), { fatal: true });
      return readBridgeFile(bridgeFile);
    });
    client = await BridgeClient.connect(file.port);
    const hello = await client.hello(file.token, clientProtocolVersion(repo));
    if (hello?.self_check !== true)
      throw new Error("连上的不是这次起的自检宿主（hello.self_check 不为 true）");
    if (!servesMeTerminal(hello)) {
      throw new Error(
        `宿主不够当 Me 终端版的宿主：account_login=${hello?.flavor?.caps?.account_login}，能力里没有 me.models`,
      );
    }
    step(`握手通过：Me ${hello.app_version ?? "?"}，不要登录，有 me.models`);
    await until("模型核心就绪", CORE_READY_MS, async () => {
      const status = await client.call("me.status");
      if (status?.state === "failed")
        throw new Error(`核心失败：${status.code} ${status.message ?? ""}`);
      return status?.state === "ready";
    });
    step("模型核心就绪");
    const providers = (await config(client, "GET", ROUTES.providers, { query: PAGE }))?.items ?? [];
    const catalog = (await client.call("models.list"))?.items ?? [];
    if (providers.length !== 0 || catalog.length !== 0) {
      throw new Error(
        `新数据根里应当没有服务商和模型：服务商 ${providers.length}、模型 ${catalog.length}`,
      );
    }
    step("首次：没有服务商、模型目录为空（终端版此时直接打开 /models 添加服务商）");
    keyWritten = true;
    await configure(client, fake, secret, step);
    const configured = await config(client, "GET", ROUTES.models, {
      query: { ...PAGE, provider_id: PROVIDER_ID },
    });
    if (!JSON.stringify(configured ?? null).includes(FAKE_MODEL))
      throw new Error("/models 的模型列表里没有刚加的模型");
    const key = catalogKeyOf((await client.call("models.list"))?.items);
    if (!key) throw new Error("终端模型目录（models.list）里没有刚加的模型");
    step(`/models 能读到：模型 ${key}`);
    if (Date.now() - started > TOTAL_BUDGET_MS - EXEC_TIMEOUT_S * 1000) {
      log(
        `${LOG} 提醒：发消息前已用 ${Date.now() - started} ms，可能赶不上宿主自检模式的 60 秒上限`,
      );
    }
    const run = await runExec(clientExe, bridgeFile, key, work);
    const out = `${run.stdout ?? ""}`;
    if (run.error || run.status !== 0 || !out.includes(FAKE_REPLY)) {
      const why = run.error?.message ?? `退出码 ${run.status}`;
      throw new Error(
        `exec 没拿到回复（${why}）：stdout=${out.slice(-400)} stderr=${`${run.stderr ?? ""}`.slice(-400)}`,
      );
    }
    if (!sawChatCall(fake.requests, secret)) {
      throw new Error(
        `假服务没收到带这把 Key 的对话请求：${describeRequests(fake.requests).join("；")}`,
      );
    }
    step(`发消息拿到回复 ${FAKE_REPLY}（上游收到带 Key 的 ${FAKE_MODEL} 请求）`);
    return steps;
  } catch (error) {
    if (stderr.trim()) log(`${LOG} 宿主 stderr 尾部：${stderr.trim().slice(-800)}`);
    if (fake.requests.length)
      log(`${LOG} 假服务收到：${describeRequests(fake.requests).join("；")}`);
    throw error;
  } finally {
    if (client && keyWritten)
      await client.call("me.key.delete", { provider: PROVIDER_ID, slot: KEY_SLOT }).catch(() => {});
    if (client) await client.call("host.shutdown", {}, 3000).catch(() => {});
    client?.close();
    await until("宿主退出", 15_000, () => host.exitCode !== null).catch(() => killTree(host));
    await fake.close();
    if (keep) log(`${LOG} 保留隔离根：${root}`);
    else fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}

function parseArgs(argv) {
  const at = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const dir = at("--dir");
  const hostExe = at("--host") ?? (dir && path.join(dir, exe("stabledge-host")));
  const clientExe = at("--client") ?? (dir && path.join(dir, exe("stabledge-tui")));
  if (!hostExe || !clientExe)
    throw new Error("用法：--dir <包根> 或 --host <宿主> --client <stabledge-tui>");
  return {
    hostExe: path.resolve(hostExe),
    clientExe: path.resolve(clientExe),
    keep: argv.includes("--keep"),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runMeTuiE2e(parseArgs(process.argv.slice(2))).then(
    () => console.log(`${LOG} OK`),
    (error) => {
      console.error(`${LOG} FAIL: ${error.message}`);
      process.exit(1);
    },
  );
}
