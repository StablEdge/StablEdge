import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import {
  AGENT_SEND_BRIDGE_TIMEOUT_MS,
  DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS,
  MAX_PLUGIN_WORKER_TIMEOUT_MS,
  MIN_PLUGIN_WORKER_TIMEOUT_MS,
} from "./bridgeConstants";
import {
  bridgeDeadlineMs,
  RUNTIME_OPERATION_TIMEOUT_MS,
  WORKER_TIMEOUT_SLACK_MS,
} from "./bridgeMessaging";
import { PLUGIN_AGENT_LITE_ACCEPT_TIMEOUT_MS } from "../plugin-agent-lite/constants";

/**
 * 注入 SDK 的 request 片段（`sdk_request_script.rs`）必须与宿主 bridge deadline 同一算法：
 * 时限常量逐个对值；片段的原样 JS 在这里执行，验证兜底时限总比宿主晚、
 * 超时与 postMessage 同步抛错都以平台错误码拒绝且不泄漏 pending。
 */
const REQUEST_SCRIPT_SOURCE = "src-tauri/src/plugin/workspace/sdk_request_script.rs";
const RAW_SCRIPT = /const REQUEST_SCRIPT: &str = r#"([\s\S]*?)"#;/;
const rust = readFileSync(resolve(REQUEST_SCRIPT_SOURCE), "utf8");

const HOST_DEADLINE_CONSTANTS: Record<string, number> = {
  AGENT_SEND_BRIDGE_TIMEOUT_MS,
  DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS,
  MIN_PLUGIN_WORKER_TIMEOUT_MS,
  MAX_PLUGIN_WORKER_TIMEOUT_MS,
  RUNTIME_OPERATION_TIMEOUT_MS,
  WORKER_TIMEOUT_SLACK_MS,
};
const SDK_SLACK_CONSTANT = "SDK_TIMEOUT_SLACK_MS";

function rustNumber(name: string): number {
  const match = new RegExp(`\\bconst ${name}: u64 = ([0-9_]+);`).exec(rust);
  if (!match) throw new Error(`${REQUEST_SCRIPT_SOURCE} 中找不到 ${name}`);
  return Number(match[1].replaceAll("_", ""));
}

function rustString(name: string): string {
  const match = new RegExp(`\\bconst ${name}: &str = "([^"]*)";`).exec(rust);
  if (!match) throw new Error(`${REQUEST_SCRIPT_SOURCE} 中找不到 ${name}`);
  return match[1];
}

type PostMessageOptions = { targetOrigin?: string; includeUserActivation?: boolean };
type PostMessage = (message: Record<string, unknown>, options: PostMessageOptions) => void;
type BridgeFailure = Error & { code?: string; retryable?: boolean };
interface BridgeReply {
  request_id: unknown;
  ok: boolean;
  result?: unknown;
  error?: Record<string, unknown>;
}
interface RequestHarness {
  request: (method: string, params?: unknown) => Promise<unknown>;
  settleBridgeReply: (message: BridgeReply) => boolean;
  hostBridgeDeadlineMs: (method: string, params: unknown) => number;
  pending: Map<string, unknown>;
}

const sdkSlackMs = rustNumber(SDK_SLACK_CONSTANT);

function loadRequestScript(postMessage: PostMessage): RequestHarness {
  const template = RAW_SCRIPT.exec(rust)?.[1];
  if (!template) throw new Error(`${REQUEST_SCRIPT_SOURCE} 中找不到 request 片段`);
  // 与 Rust `render()` 注入的 const 前缀同名同值。
  const prefix = [
    ...Object.keys(HOST_DEADLINE_CONSTANTS).map((name) => `const ${name} = ${rustNumber(name)};`),
    `const ${SDK_SLACK_CONSTANT} = ${sdkSlackMs};`,
    `const AGENT_SEND_METHODS = ${JSON.stringify([
      PLUGIN_WORKSPACE_METHOD.AGENT_LITE_SEND,
      PLUGIN_WORKSPACE_METHOD.AGENT_TRIGGER,
    ])};`,
    `const WORKER_INVOKE_METHOD = ${JSON.stringify(PLUGIN_WORKSPACE_METHOD.WORKER_INVOKE)};`,
    `const RUNTIME_OPERATION_PREFIX = ${JSON.stringify(rustString("RUNTIME_OPERATION_PREFIX"))};`,
    `const BRIDGE_TIMEOUT_CODE = ${JSON.stringify(PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_BRIDGE_TIMEOUT)};`,
    `const INVALID_REQUEST_CODE = ${JSON.stringify(PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST)};`,
  ].join("\n");
  const factory = new Function(
    "window",
    "context",
    `${prefix}\n${template}\nreturn { request, settleBridgeReply, hostBridgeDeadlineMs, pending };`,
  ) as (
    win: { parent: { postMessage: PostMessage } },
    context: { protocolVersion: string; instanceId: string; nonce: string },
  ) => RequestHarness;
  return factory(
    { parent: { postMessage } },
    { protocolVersion: "1.0", instanceId: "instance", nonce: "nonce" },
  );
}

/** 记下 Promise 的结局，便于在推进假时钟的过程中断言「还没结束」。 */
function track(promise: Promise<unknown>) {
  const state: { settled: boolean; value?: unknown; error?: BridgeFailure } = { settled: false };
  promise.then(
    (value) => Object.assign(state, { settled: true, value }),
    (error: BridgeFailure) => Object.assign(state, { settled: true, error }),
  );
  return state;
}

describe("SDK bridge request deadline", () => {
  it("mirrors the host deadline constants", () => {
    for (const [name, value] of Object.entries(HOST_DEADLINE_CONSTANTS)) {
      expect(rustNumber(name), name).toBe(value);
    }
    expect(sdkSlackMs).toBeGreaterThan(0);
  });

  it("gives agent sends more time than the engine waits for host acceptance", () => {
    for (const method of [
      PLUGIN_WORKSPACE_METHOD.AGENT_LITE_SEND,
      PLUGIN_WORKSPACE_METHOD.AGENT_TRIGGER,
    ]) {
      expect(bridgeDeadlineMs(method, {})).toBe(AGENT_SEND_BRIDGE_TIMEOUT_MS);
    }
    expect(AGENT_SEND_BRIDGE_TIMEOUT_MS).toBeGreaterThan(PLUGIN_AGENT_LITE_ACCEPT_TIMEOUT_MS);
    // 其余方法仍是 30 秒。
    expect(bridgeDeadlineMs(PLUGIN_WORKSPACE_METHOD.AGENT_LITE_STOP, {})).toBe(
      DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS,
    );
  });

  it("computes the same deadline as the host for every method shape", () => {
    const harness = loadRequestScript(() => {});
    const invoke = PLUGIN_WORKSPACE_METHOD.WORKER_INVOKE;
    const cases: Array<[string, Record<string, unknown>]> = [
      [PLUGIN_WORKSPACE_METHOD.STORAGE_GET, { key: "k" }],
      [PLUGIN_WORKSPACE_METHOD.STORAGE_GET, { operation: "runtime.chat" }],
      [invoke, { operation: "runtime.chat" }],
      [invoke, { operation: "runtimes.chat" }],
      [invoke, { operation: "probe.echo" }],
      [invoke, { operation: "probe.slow", timeout_ms: 60_000 }],
      [invoke, { operation: "probe.slow", timeout_ms: 10_000_000 }],
      [invoke, { operation: "probe.fast", timeout_ms: 1 }],
      [invoke, { operation: "probe.fast", timeout_ms: -5 }],
      [invoke, { operation: "probe.slow", timeout_ms: "60000" }],
      [PLUGIN_WORKSPACE_METHOD.AGENT_LITE_SEND, { message: "hi" }],
      [PLUGIN_WORKSPACE_METHOD.AGENT_TRIGGER, { message: "hi" }],
      [PLUGIN_WORKSPACE_METHOD.AGENT_LITE_STOP, { thread_id: "t" }],
    ];
    for (const [method, params] of cases) {
      expect(
        harness.hostBridgeDeadlineMs(method, params),
        `${method} ${JSON.stringify(params)}`,
      ).toBe(bridgeDeadlineMs(method, params));
    }
  });
});

describe("SDK bridge request fallback", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("rejects with BRIDGE_TIMEOUT only after the host deadline plus the SDK slack", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const harness = loadRequestScript((message) => sent.push(message));
    const params = { operation: "runtime.chat" };
    const state = track(harness.request(PLUGIN_WORKSPACE_METHOD.WORKER_INVOKE, params));
    const deadline = bridgeDeadlineMs(PLUGIN_WORKSPACE_METHOD.WORKER_INVOKE, params);

    await vi.advanceTimersByTimeAsync(deadline + sdkSlackMs - 1);
    expect(state.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(state.error?.code).toBe(PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_BRIDGE_TIMEOUT);
    expect(state.error?.retryable).toBe(false);
    expect(harness.pending.size).toBe(0);
    // 兜底之后迟到的宿主回包查不到 pending，被忽略。
    expect(harness.settleBridgeReply({ request_id: sent[0].request_id, ok: true })).toBe(false);
  });

  it("settles on the host reply and clears the fallback timer", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const options: PostMessageOptions[] = [];
    // 带 includeUserActivation：浏览器才会在消息事件上附带激活状态供宿主核实。
    const harness = loadRequestScript((message, sendOptions) => {
      sent.push(message);
      options.push(sendOptions);
    });
    const ok = track(harness.request(PLUGIN_WORKSPACE_METHOD.STORAGE_GET, { key: "k" }));
    const failed = track(harness.request(PLUGIN_WORKSPACE_METHOD.STORAGE_GET, { key: "k" }));
    expect(options[0]).toEqual({ targetOrigin: "*", includeUserActivation: true });
    expect(sent[0]).toMatchObject({
      protocol_version: "1.0",
      instance_id: "instance",
      nonce: "nonce",
      method: PLUGIN_WORKSPACE_METHOD.STORAGE_GET,
    });
    expect(harness.settleBridgeReply({ request_id: sent[0].request_id, ok: true, result: 7 })).toBe(
      true,
    );
    const hostError = {
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_SESSION_EXPIRED,
      message: "gone",
      retryable: true,
    };
    harness.settleBridgeReply({ request_id: sent[1].request_id, ok: false, error: hostError });
    await vi.advanceTimersByTimeAsync(0);
    expect(ok).toMatchObject({ settled: true, value: 7 });
    expect(failed.error).toMatchObject(hostError);
    expect(vi.getTimerCount()).toBe(0);
    expect(harness.pending.size).toBe(0);
  });

  it("rejects with INVALID_REQUEST when postMessage throws synchronously", async () => {
    const harness = loadRequestScript(() => {
      throw Object.assign(new Error("could not be cloned"), { name: "DataCloneError", code: 25 });
    });
    const state = track(harness.request(PLUGIN_WORKSPACE_METHOD.STORAGE_SET, { value: () => 1 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(state.error?.code).toBe(PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST);
    expect(state.error?.retryable).toBe(false);
    expect(state.error?.message).toContain("could not be cloned");
    expect(harness.pending.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
