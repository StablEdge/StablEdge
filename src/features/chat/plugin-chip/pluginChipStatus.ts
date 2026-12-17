/**
 * 插件包裹的失效态：按「当前」插件列表判（共用「/」能力的插件快照，不另起轮询）。
 * - 快照没读过：一律按可用画，不误报；
 * - 列表里已经没有这个插件：已卸载；
 * - 有记录但不是启用：已停用（虚线、灰，双击不打开）。
 */
import { useEffect } from "react";
import type { PluginRecord } from "../../../generated/commands";
import {
  ensureCapabilitySnapshot,
  useCapabilitySnapshotStore,
} from "../capability-mention/catalog/capabilitySnapshotStore";
import { PLUGIN_STATUS_ENABLED } from "../capability-mention/ref/constants";
import { PLUGIN_CHIP_STATUS, type PluginChipStatus } from "./constants";

export function pluginChipStatusOf(
  pluginId: string,
  plugins: readonly PluginRecord[],
  loaded: boolean,
): PluginChipStatus {
  if (!loaded) return PLUGIN_CHIP_STATUS.OK;
  const record = plugins.find((item) => item.plugin_id === pluginId);
  if (!record) return PLUGIN_CHIP_STATUS.REMOVED;
  return record.status === PLUGIN_STATUS_ENABLED
    ? PLUGIN_CHIP_STATUS.OK
    : PLUGIN_CHIP_STATUS.DISABLED;
}

/** 同步读快照里的当前状态（命令式 DOM 画包裹时用）。 */
export function currentPluginChipStatus(pluginId: string): PluginChipStatus {
  const { plugins, loadedAt } = useCapabilitySnapshotStore.getState();
  return pluginChipStatusOf(pluginId, plugins, loadedAt !== null);
}

/** 快照里的插件名（清单原文）；没有记录时为 null。 */
export function pluginNameOf(pluginId: string, plugins: readonly PluginRecord[]): string | null {
  const manifest = plugins.find((item) => item.plugin_id === pluginId)?.manifest;
  return manifest ? manifest.display_name || manifest.name : null;
}

/** 订阅插件状态；首次挂载时按快照有效期补读一次。 */
export function usePluginChipStatus(pluginId: string): {
  status: PluginChipStatus;
  pluginName: string | null;
} {
  const plugins = useCapabilitySnapshotStore((s) => s.plugins);
  const loaded = useCapabilitySnapshotStore((s) => s.loadedAt !== null);
  useEffect(() => {
    void ensureCapabilitySnapshot();
  }, []);
  return {
    status: pluginChipStatusOf(pluginId, plugins, loaded),
    pluginName: pluginNameOf(pluginId, plugins),
  };
}
