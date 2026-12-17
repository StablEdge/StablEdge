import { useCallback, useEffect, useState } from "react";
import { logger } from "../../platform/log";
import {
  listPluginWindows,
  listenPluginWindowChanged,
  type PluginWindowInfo,
} from "../../platform/pluginWindows";
import { PLUGIN_WINDOW_LOG_TAG } from "./constants";

const NO_WINDOWS: PluginWindowInfo[] = [];

/**
 * 当前打开中的插件窗口：复用宿主 `plugin_window_list`，在 `plugin_window_changed`
 * （打开 / 关闭 / 聚焦）时重读。与设置页 `PluginWindowList` 同一数据源，不新增 Rust 命令。
 *
 * `enabled` 为 false 时不读宿主、不订阅事件，返回空列表：「/」菜单关着、悬停卡片不是外置窗口
 * 插件时用不到，不必每次挂载都问一遍宿主。
 */
export function useOpenPluginWindows(enabled = true): PluginWindowInfo[] {
  const [windows, setWindows] = useState<PluginWindowInfo[]>(NO_WINDOWS);

  const refresh = useCallback(() => {
    void listPluginWindows()
      .then(setWindows)
      .catch((error: unknown) => {
        logger.warn(`${PLUGIN_WINDOW_LOG_TAG} list failed`, { error: String(error) });
      });
  }, []);

  useEffect(() => {
    if (!enabled) return;
    refresh();
    const off = listenPluginWindowChanged(refresh).catch(() => null);
    return () => {
      void off.then((dispose) => dispose?.());
    };
  }, [enabled, refresh]);

  return enabled ? windows : NO_WINDOWS;
}

/** 某插件某窗口是否已打开；返回第一个匹配窗口（单实例时就是唯一一个）。 */
export function findOpenWindow(
  windows: readonly PluginWindowInfo[],
  pluginId: string,
  windowId: string | null | undefined,
): PluginWindowInfo | undefined {
  if (!windowId) return undefined;
  return windows.find((item) => item.plugin_id === pluginId && item.window_id === windowId);
}
