/**
 * 窗口中继的插件窗口壳页这一端（Q459，`docs/events.md` §2.57）。
 *
 * - {@link relayPluginWindowMethod}：把 iframe 里插件发来的中继方法交宿主转主窗口；`user_activated`
 *   取壳页入口按浏览器激活状态核实后的值（`bridgeUserActivation` 已改写过信封），插件自报的不算。
 * - {@link subscribePluginWindowRelayEvents}：收宿主投给本窗口的回推事件，只转给本窗口自己的实例。
 *
 * 宿主按调用方 label 与窗口会话判授权，这里不再判；参数原样转，不打日志。
 */
import type { JsonValue } from "../../../generated/commands";
import { logger } from "../../../platform/log";
import {
  invokePluginWindowRelay,
  listenPluginWindowRelayEvent,
  type PluginWindowRelayEventPayload,
  type PluginWindowRelayInvokeRequest,
  type PluginWindowRelayOutcome,
} from "../../../platform/pluginWindowRelay";
import { USER_ACTIVATED_PARAM } from "../../plugin-workspace/surface/bridgeUserActivation";
import { PLUGIN_WINDOW_RELAY_LOG_TAG as TAG } from "./relayConstants";

export interface PluginWindowRelayShellDeps {
  invoke: (request: PluginWindowRelayInvokeRequest) => Promise<PluginWindowRelayOutcome>;
}

const liveShellDeps: PluginWindowRelayShellDeps = { invoke: invokePluginWindowRelay };

/** 结论 → 返回值；失败时抛带 `code` / `retryable` / `details` 的错误，由 bridge 原样回给插件。 */
export function unwrapRelayOutcome(outcome: PluginWindowRelayOutcome): unknown {
  if (outcome.ok) return outcome.result ?? null;
  const error = outcome.error;
  const message = error?.message ?? "";
  throw Object.assign(new Error(message), {
    code: error?.code,
    retryable: error?.retryable ?? false,
    ...(error?.details ? { details: error.details } : {}),
  });
}

export async function relayPluginWindowMethod(
  instanceId: string,
  method: string,
  params: Record<string, unknown>,
  deps: PluginWindowRelayShellDeps = liveShellDeps,
): Promise<unknown> {
  const outcome = await deps.invoke({
    instance_id: instanceId,
    method,
    // 信封参数已过 bridgeValidation（纯 JSON 对象），这里只是收窄类型。
    params: params as JsonValue,
    user_activated: params[USER_ACTIVATED_PARAM] === true,
  });
  return unwrapRelayOutcome(outcome);
}

export interface PluginWindowRelayEventDeps {
  listen: (handler: (payload: PluginWindowRelayEventPayload) => void) => Promise<() => void>;
}

const liveEventDeps: PluginWindowRelayEventDeps = { listen: listenPluginWindowRelayEvent };

/**
 * 订阅回推事件，只把 `instance_id` 等于本窗口实例的交给 `post`（宿主本就只 `emit_to` 本窗口，
 * 这里再挡一次壳页重载后旧实例的残留）。返回注销函数。
 */
export function subscribePluginWindowRelayEvents(
  instanceId: () => string | null,
  post: (instanceId: string, event: string, payload: unknown) => void,
  deps: PluginWindowRelayEventDeps = liveEventDeps,
): () => void {
  // 包一层 Promise：订阅在非 Tauri 环境里可能同步抛错，也走下面的 catch。
  const off = Promise.resolve()
    .then(() =>
      deps.listen((payload) => {
        const own = instanceId();
        if (!own || payload.instance_id !== own) return;
        post(own, payload.event, payload.payload);
      }),
    )
    .catch((error: unknown) => {
      logger.warn(`${TAG} subscribe relay events failed`, { error: String(error) });
      return null;
    });
  return () => {
    void off.then((dispose) => dispose?.());
  };
}
