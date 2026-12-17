import type { JsonValue, PluginSurfaceMessageSender } from "../../../generated/commands";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_EVENT,
} from "../../../generated/pluginWorkspaceProtocol";
import { bridgeError } from "../bridgeMessaging";
import { PLUGIN_SURFACE_KIND, type PluginSurfaceHostKind } from "./pluginSurfaceConstants";
import { listPluginSurfaces, postPluginSurfaceEvent } from "./pluginSurfaceRegistry";
import type { PluginSurfaceContext } from "./pluginSurfaceTypes";

/**
 * W4 窗口间通信（方案「W4 设计」）：同一插件的 surface 之间互发消息。
 *
 * 本文件只有纯逻辑：入参校验、发送方身份、在**本 webview** 内按目标投递。
 * 跨 webview（其他工作区窗口、插件窗口）由 Rust `plugin_surface_post_message` 用 `emit_to`
 * 转发，接收窗口收到宿主事件后同样走 {@link deliverSurfaceMessageLocally}。
 */

/** 单条消息 `data` 序列化为 JSON 后的字节上限；与 Rust `messaging::MAX_MESSAGE_BYTES` 一致。 */
export const MAX_SURFACE_MESSAGE_BYTES = 64 * 1024;
/** 每插件每个限流窗口最多发送的消息数；与 Rust `MAX_MESSAGES_PER_PLUGIN` 一致。 */
export const MAX_SURFACE_MESSAGES_PER_WINDOW = 60;
export const SURFACE_MESSAGE_RATE_WINDOW_MS = 1_000;
/** JSON 嵌套深度上限：防止深层结构把校验递归撑爆。 */
export const MAX_SURFACE_MESSAGE_DEPTH = 64;
/** 窗口壳页经 `initialContext` 把自己的 handle 交给宿主，用于按 handle 投递。 */
export const SURFACE_WINDOW_HANDLE_CONTEXT_KEY = "window_handle";

/** 目标：`all` 或某一种可收消息的 surface。 */
export const SURFACE_MESSAGE_TARGET = {
  ALL: "all",
  WORKSPACE: PLUGIN_SURFACE_KIND.WORKSPACE,
  WINDOW: PLUGIN_SURFACE_KIND.WINDOW,
  PAGE: PLUGIN_SURFACE_KIND.PAGE,
  TOPBAR: PLUGIN_SURFACE_KIND.TOPBAR,
  EDITOR: PLUGIN_SURFACE_KIND.EDITOR,
} as const;

export type SurfaceMessageTarget =
  (typeof SURFACE_MESSAGE_TARGET)[keyof typeof SURFACE_MESSAGE_TARGET];
/** 可收发消息的 surface 种类（个人信息条不嵌 iframe，不在此列）。 */
export type SurfaceMessageKind = Exclude<SurfaceMessageTarget, typeof SURFACE_MESSAGE_TARGET.ALL>;

const TARGETS: ReadonlySet<string> = new Set(Object.values(SURFACE_MESSAGE_TARGET));

/**
 * 发送方身份：由宿主填写，插件无法伪造。以生成类型为准（Rust `PluginSurfaceMessageSender`），
 * 宿主命令返回和跨窗口事件里的 `from` 原样透传。
 */
export type SurfaceMessageSender = PluginSurfaceMessageSender;

/** 已校验的一条 `surface.post_message`。 */
export interface SurfaceMessageRequest {
  target: SurfaceMessageTarget;
  windowHandle?: string;
  data: JsonValue;
}

/** 在本 webview 内投递所需的信息。 */
export interface SurfaceMessageDelivery {
  pluginId: string;
  target: SurfaceMessageTarget;
  windowHandle?: string;
  from: SurfaceMessageSender;
  data: unknown;
  /** 发送方实例：跳过它，消息不回环。 */
  excludeInstanceId?: string;
}

const INVALID = PLUGIN_WORKSPACE_ERROR.PLUGIN_SURFACE_MESSAGE_INVALID;

export function isSurfaceMessageKind(kind: PluginSurfaceHostKind): kind is SurfaceMessageKind {
  return kind !== PLUGIN_SURFACE_KIND.PROFILE && TARGETS.has(kind);
}

function isPlainObject(value: object): boolean {
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** 只接受 JSON 能原样往返的值：null、布尔、有限数字、字符串、数组、普通对象。 */
export function isJsonValue(value: unknown, depth = 0): value is JsonValue {
  if (depth > MAX_SURFACE_MESSAGE_DEPTH) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object") return false;
  if (Array.isArray(value)) return value.every((item) => isJsonValue(item, depth + 1));
  if (!isPlainObject(value)) return false;
  return Object.values(value).every((item) => isJsonValue(item, depth + 1));
}

export function surfaceMessageBytes(data: unknown): number {
  return new TextEncoder().encode(JSON.stringify(data)).byteLength;
}

/** 校验插件给的 `surface.post_message` 参数。 */
export function parseSurfaceMessageParams(params: Record<string, unknown>): SurfaceMessageRequest {
  const { target, window_handle: windowHandle, data } = params;
  if (typeof target !== "string" || !TARGETS.has(target)) {
    throw bridgeError(INVALID, "target is invalid");
  }
  if (windowHandle !== undefined) {
    if (typeof windowHandle !== "string" || windowHandle.length === 0) {
      throw bridgeError(INVALID, "window_handle must be a string");
    }
    if (target !== SURFACE_MESSAGE_TARGET.WINDOW) {
      throw bridgeError(INVALID, "window_handle requires target window");
    }
  }
  if (!("data" in params) || !isJsonValue(data)) {
    throw bridgeError(INVALID, "data must be JSON-serializable");
  }
  const bytes = surfaceMessageBytes(data);
  if (bytes > MAX_SURFACE_MESSAGE_BYTES) {
    throw Object.assign(
      bridgeError(PLUGIN_WORKSPACE_ERROR.PLUGIN_SURFACE_MESSAGE_TOO_LARGE, "message is too large"),
      { details: { actualBytes: bytes, limitBytes: MAX_SURFACE_MESSAGE_BYTES } },
    );
  }
  return { target: target as SurfaceMessageTarget, windowHandle, data: data as JsonValue };
}

/** surface 自己的窗口 handle（壳页经 initialContext 提供；其它位置没有）。 */
export function surfaceWindowHandle(context: PluginSurfaceContext): string | undefined {
  const handle = context.initialContext?.[SURFACE_WINDOW_HANDLE_CONTEXT_KEY];
  return typeof handle === "string" ? handle : undefined;
}

function matchesTarget(context: PluginSurfaceContext, delivery: SurfaceMessageDelivery): boolean {
  if (!isSurfaceMessageKind(context.surfaceKind)) return false;
  if (delivery.target === SURFACE_MESSAGE_TARGET.ALL) return true;
  if (context.surfaceKind !== delivery.target) return false;
  return (
    delivery.windowHandle === undefined || surfaceWindowHandle(context) === delivery.windowHandle
  );
}

/** 在本 webview 内投递给同插件、命中目标、且不是发送方本身的 surface；返回送达数。 */
export function deliverSurfaceMessageLocally(delivery: SurfaceMessageDelivery): number {
  const payload = { from: delivery.from, data: delivery.data };
  let delivered = 0;
  for (const context of listPluginSurfaces(delivery.pluginId)) {
    if (context.instanceId === delivery.excludeInstanceId) continue;
    if (!matchesTarget(context, delivery)) continue;
    if (
      postPluginSurfaceEvent(context.instanceId, PLUGIN_WORKSPACE_EVENT.SURFACE_MESSAGE, payload)
    ) {
      delivered += 1;
    }
  }
  return delivered;
}
