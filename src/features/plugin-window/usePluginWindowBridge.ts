import { useEffect, useRef } from "react";
import { logger } from "../../platform/log";
import { listenPluginWindowChanged, openPluginWindow } from "../../platform/pluginWindows";
import { hasTauriWindow, isMainWindow } from "../../platform/windowIdentity";
import { registerPluginWindowOpener, type PluginWindowOpenRequest } from "../plugin-pages";
import { PLUGIN_WINDOW_LOG_TAG } from "./constants";
import { broadcastPluginWindowChange } from "./pluginWindowEvents";
import {
  installPluginWindowRelayMain,
  subscribeShellPluginWindowRelay,
} from "./relay/installPluginWindowRelay";
import { installShellChatChipRelay } from "./relay/relayChatChip";
import { installShellChipDragRelay } from "./relay/relayChipDrag";
import { installShellProfileStatusRelay } from "./relay/relayProfileStatus";
import { installWindowBridgeMethods, type PluginWindowSelf } from "./windowBridgeMethods";

/** 信息条菜单 `opens.kind = window`：宿主入口，不带 instance_id。 */
export async function openPluginWindowFromHost(request: PluginWindowOpenRequest): Promise<void> {
  await openPluginWindow({
    plugin_id: request.pluginId,
    window_id: request.windowId,
    user_activated: request.userActivated,
  });
}

/** 订阅 `plugin_window_changed` 并转成本窗口 surface 的 bridge 事件；返回注销函数。 */
export function subscribePluginWindowEvents(): () => void {
  const off = listenPluginWindowChanged(broadcastPluginWindowChange).catch((error: unknown) => {
    logger.warn(`${PLUGIN_WINDOW_LOG_TAG} subscribe plugin_window_changed failed`, {
      error: String(error),
    });
    return null;
  });
  return () => {
    void off.then((dispose) => dispose?.());
  };
}

/**
 * 工作区窗口（主窗口与 `workspace-*`）里装一次：注册 `window.*` 方法（代面板转发）、
 * 转发窗口事件，并把「打开插件窗口」接进信息条菜单。主窗口另装窗口中继的主窗口端（Q459）。
 */
export function useWorkspacePluginWindowBridge(): void {
  useEffect(() => {
    const offMethods = installWindowBridgeMethods(null);
    const offEvents = subscribePluginWindowEvents();
    const offOpener = registerPluginWindowOpener(openPluginWindowFromHost);
    // 取不到窗口元数据时 `isMainWindow` 按 main 处理；中继只在真的主窗口里装。
    const offRelay = isMainWindow() && hasTauriWindow() ? installPluginWindowRelayMain() : null;
    return () => {
      offRelay?.();
      offOpener();
      offEvents();
      offMethods();
    };
  }, []);
}

/**
 * 插件窗口壳页里装一次：`self` 走 latest-ref，换引用不重挂注册。`instanceId` 是本窗口的插件实例，
 * 中继回推的事件只转给它；`profile.set_status`、`chat.insert_chip`、`chat.chip_drag` 也以它的名义经中继交主窗口。
 */
export function useShellPluginWindowBridge(self: PluginWindowSelf, instanceId: string): void {
  const latest = useRef(self);
  latest.current = self;
  useEffect(() => {
    const offMethods = installWindowBridgeMethods({
      capabilities: () => latest.current.capabilities(),
      onTitle: (title) => latest.current.onTitle?.(title),
    });
    const offEvents = subscribePluginWindowEvents();
    return () => {
      offEvents();
      offMethods();
    };
  }, []);
  useEffect(() => {
    if (!hasTauriWindow()) return undefined;
    const offRelayEvents = subscribeShellPluginWindowRelay(instanceId);
    const offProfileStatus = installShellProfileStatusRelay(instanceId);
    const offChatChip = installShellChatChipRelay(instanceId);
    const offChipDrag = installShellChipDragRelay(instanceId);
    return () => {
      offChipDrag();
      offChatChip();
      offProfileStatus();
      offRelayEvents();
    };
  }, [instanceId]);
}
