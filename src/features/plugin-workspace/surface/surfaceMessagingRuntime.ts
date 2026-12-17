import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../../generated/pluginWorkspaceProtocol";
import { CMD } from "../../../platform/commands";
import { EVENT } from "../../../platform/events";
import { invokeCmd, isTauriRuntime } from "../../../platform/invoke";
import { listenHostEventInWindow, type UnlistenFn } from "../../../platform/listen";
import { bridgeError } from "../bridgeMessaging";
import type { PluginSurfaceRequestHandler } from "./pluginSurfaceTypes";
import {
  deliverSurfaceMessageLocally,
  isSurfaceMessageKind,
  parseSurfaceMessageParams,
  surfaceWindowHandle,
  type SurfaceMessageRequest,
  type SurfaceMessageSender,
} from "./surfaceMessaging";
import { registerPluginSurfaceMethodHandler } from "./surfaceMethodRouter";

/**
 * W4 运行时接线：注册 `surface.post_message` 处理器 + 订阅宿主事件 `plugin_surface_message`。
 *
 * 发送：先交 Rust 裁决（插件 id、发送方身份、大小、限频）并 `emit_to` 到其他窗口，
 * 成功后用 Rust 返回的 `from` 在本 webview 内投递给同插件的其他 surface（不回给发送方）。
 * 接收：其他窗口转来的消息在本 webview 内按插件与目标投递。
 * 非 Tauri 运行时（单测 / 浏览器预览）只做本地投递，`from` 由本地上下文推出。
 */

/** 把一条消息交给宿主转发；返回宿主裁定的发送方身份。 */
export type SurfaceMessageForwarder = (
  request: SurfaceMessageRequest & {
    instanceId: string;
    senderKind: SurfaceMessageSender["surface_kind"];
  },
) => Promise<SurfaceMessageSender>;

const forwardViaHost: SurfaceMessageForwarder = async (request) => {
  const result = await invokeCmd(CMD.PLUGIN_SURFACE_POST_MESSAGE, {
    request: {
      instance_id: request.instanceId,
      sender_kind: request.senderKind,
      target: request.target,
      window_handle: request.windowHandle,
      data: request.data,
    },
  });
  return result.from;
};

export interface SurfaceMessageHandlerOptions {
  /** 覆盖跨窗口转发（测试注入）；缺省时 Tauri 运行时走宿主命令，否则只本地投递。 */
  forward?: SurfaceMessageForwarder | null;
}

export function createSurfaceMessageHandler(
  options: SurfaceMessageHandlerOptions = {},
): PluginSurfaceRequestHandler {
  const forward =
    options.forward === undefined ? (isTauriRuntime() ? forwardViaHost : null) : options.forward;
  return async ({ envelope, context }) => {
    if (!isSurfaceMessageKind(context.surfaceKind)) {
      throw bridgeError(
        PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
        "this surface cannot post messages",
      );
    }
    const message = parseSurfaceMessageParams(envelope.params);
    const localFrom: SurfaceMessageSender = {
      surface_kind: context.surfaceKind,
      ...(surfaceWindowHandle(context) ? { window_handle: surfaceWindowHandle(context) } : {}),
    };
    const from = forward
      ? await forward({
          instanceId: context.instanceId,
          senderKind: context.surfaceKind,
          target: message.target,
          windowHandle: message.windowHandle,
          data: message.data,
        })
      : localFrom;
    deliverSurfaceMessageLocally({
      pluginId: context.pluginId,
      target: message.target,
      windowHandle: message.windowHandle,
      from,
      data: message.data,
      excludeInstanceId: context.instanceId,
    });
    // 目标不存在时静默丢弃：不告诉插件送达与否，也就不暴露别的窗口是否存在。
    return {};
  };
}

function listenRemoteMessages(): () => void {
  let stopped = false;
  let off: UnlistenFn | undefined;
  void listenHostEventInWindow(EVENT.HOST.PLUGIN_SURFACE_MESSAGE, (event) => {
    const payload = event.payload;
    deliverSurfaceMessageLocally({
      pluginId: payload.plugin_id,
      target: payload.target,
      from: payload.from,
      data: payload.data,
    });
  }).then((unlisten) => {
    if (stopped) unlisten();
    else off = unlisten;
  });
  return () => {
    stopped = true;
    off?.();
  };
}

/** 注册处理器并（Tauri 运行时）订阅跨窗口消息，返回卸载函数。 */
export function installPluginSurfaceMessaging(
  options: SurfaceMessageHandlerOptions = {},
): () => void {
  const unregister = registerPluginSurfaceMethodHandler(
    PLUGIN_WORKSPACE_METHOD.SURFACE_POST_MESSAGE,
    createSurfaceMessageHandler(options),
  );
  const stopListening = isTauriRuntime() ? listenRemoteMessages() : () => undefined;
  return () => {
    unregister();
    stopListening();
  };
}

let retainCount = 0;
let teardown: (() => void) | null = null;

/**
 * 引用计数的安装：每个 `PluginSurfaceHost` 挂载时 retain、卸载时 release。
 * 这样侧栏、整页、顶栏与插件窗口壳页都自动具备 W4，不需要改 AppShell。
 */
export function retainPluginSurfaceMessaging(): () => void {
  retainCount += 1;
  if (retainCount === 1) teardown = installPluginSurfaceMessaging();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    retainCount -= 1;
    if (retainCount === 0) {
      teardown?.();
      teardown = null;
    }
  };
}
