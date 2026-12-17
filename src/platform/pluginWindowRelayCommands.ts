/**
 * Q459 窗口中继两条命令的 args / result 契约与两个宿主事件的 payload（`docs/events.md` §2.57）。
 *
 * 宿主源头在 `src-tauri/src/plugin/window/relay_types.rs`。本线未跑 `codegen:commands`，
 * `src/generated/commands.ts` 里还没有这些类型，所以先按 Rust 定义手写（与 `cloudDriveCommands.ts`
 * 同样的过渡做法）；跑过 codegen 后改成 `P<"pluginWindowRelayInvoke">` 等生成类型，形状不变。
 *
 * 经 `PluginWindowCommandContracts extends` 合并；命令名常量登记在 `commands.ts` 的 `CMD`。
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { JsonValue } from "../generated/commands";

/** `plugin_window_relay_invoke`：窗口壳页代 iframe 里的插件发一条中继请求。 */
export interface PluginWindowRelayInvokeRequest {
  /** 壳页从已核对 nonce 的会话里取；宿主再与窗口登记表比对。 */
  instance_id: string;
  method: string;
  params?: JsonValue | null;
  /** 壳页按浏览器激活状态核实后的值（`bridgeUserActivation`），不是插件自报的。 */
  user_activated?: boolean | null;
}

/** 方法报错；`details` 只可能有 `reason` / `host_error_code` / `field`。 */
export interface PluginWindowRelayError {
  code: string;
  message: string;
  retryable: boolean;
  details?: Partial<Record<string, string>>;
}

/** 一次中继的结论：`ok` 时带 `result`，否则带 `error`。 */
export interface PluginWindowRelayOutcome {
  ok: boolean;
  result?: JsonValue;
  error?: PluginWindowRelayError;
}

/** `plugin_window_relay_main` 的 `op` 取值（与 Rust `PluginWindowRelayMainRequest` serde 名一致）。 */
export const PLUGIN_WINDOW_RELAY_OP = {
  READY: "ready",
  OFFLINE: "offline",
  RESPOND: "respond",
  EMIT: "emit",
} as const;

type Op = typeof PLUGIN_WINDOW_RELAY_OP;

/** 主窗口这一端的四种操作（宿主只许 `main` 调）。 */
export type PluginWindowRelayMainRequest =
  | { op: Op["READY"] }
  | { op: Op["OFFLINE"]; epoch: number }
  | { op: Op["RESPOND"]; relay_id: string; outcome: PluginWindowRelayOutcome }
  | { op: Op["EMIT"]; event: string; instance_id?: string | null; payload?: JsonValue | null };

/**
 * - `delivered`：`emit` 时是否投递到了至少一个窗口；`respond` 时是否对上了挂起请求
 *   （`false` 表示这个 `relay_id` 已作废、窗口已被告知失败）；其余为 `false`。
 * - `epoch`：当前就绪代数（`ready` 返回新的一代，供之后 `offline` 使用）。
 */
export interface PluginWindowRelayMainResult {
  delivered: boolean;
  epoch: number;
}

/** 宿主事件 `plugin_window_relay_request` 的 payload：只 `emit_to` 主窗口，载荷带消息正文，不打日志。 */
export interface PluginWindowRelayRequestPayload {
  relay_id: string;
  plugin_id: string;
  workspace_id: string;
  /** 发起窗口的 surface 实例；主窗口以它作为这一轮的来源实例。 */
  instance_id: string;
  method: string;
  params: JsonValue;
  /** 宿主按窗口会话核出的中继权限（契约第 24 条）；主窗口对窗口实例只用这份清单。 */
  granted: string[];
  user_activated: boolean;
}

/** 宿主事件 `plugin_window_relay_event` 的 payload：只 `emit_to` 目标插件窗口。 */
export interface PluginWindowRelayEventPayload {
  instance_id: string;
  event: string;
  payload: JsonValue;
}

export interface PluginWindowRelayCommandContracts {
  plugin_window_relay_invoke: {
    args: { request: PluginWindowRelayInvokeRequest };
    result: PluginWindowRelayOutcome;
  };
  plugin_window_relay_main: {
    args: { request: PluginWindowRelayMainRequest };
    result: PluginWindowRelayMainResult;
  };
}
