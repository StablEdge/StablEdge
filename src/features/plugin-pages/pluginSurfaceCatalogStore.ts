import { create } from "zustand";
import { logger } from "../../platform/log";
import { listPluginRecords } from "../../platform/pluginWorkspace";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PLUGIN_PAGES_LOG_TAG, PREF_KEY_ACTIVE_PLUGIN_PAGE } from "./constants";
import {
  EMPTY_PLUGIN_SURFACE_CATALOG,
  mapPluginSurfaceCatalog,
  type PluginSurfaceCatalog,
} from "./pluginSurfaceCatalog";

export interface PluginSurfaceCatalogState {
  catalog: PluginSurfaceCatalog;
  /** 至少成功拉过一次插件列表；之前不判断「插件页已消失」，避免启动时误回落。 */
  loaded: boolean;
  /** 信息条状态文字，键为 `pluginId:itemId`；已清洗、限长。 */
  statuses: Record<string, string>;
  /** 当前（或上次）打开的插件页键；`null` 时回退到偏好里记着的那一个。 */
  activePageKey: string | null;
  /** 「打开插件页」请求序号：导航钩子看到它变化就切到插件页。 */
  pageRequestSeq: number;
  refresh: () => Promise<void>;
  /** 测试与同步入口：直接换一份目录（会顺带清掉已不存在项的状态文字）。 */
  applyCatalog: (catalog: PluginSurfaceCatalog) => void;
  setStatus: (key: string, text: string) => void;
  openPage: (key: string) => void;
}

let refreshGeneration = 0;

function pruneStatuses(
  statuses: Record<string, string>,
  catalog: PluginSurfaceCatalog,
): Record<string, string> {
  const alive = new Set(catalog.profileItems.map((entry) => entry.key));
  const kept = Object.entries(statuses).filter(([key]) => alive.has(key));
  return kept.length === Object.keys(statuses).length ? statuses : Object.fromEntries(kept);
}

export const usePluginSurfaceCatalogStore = create<PluginSurfaceCatalogState>((set, get) => ({
  catalog: EMPTY_PLUGIN_SURFACE_CATALOG,
  loaded: false,
  statuses: {},
  activePageKey: null,
  pageRequestSeq: 0,

  refresh: async () => {
    const generation = ++refreshGeneration;
    try {
      const records = await listPluginRecords();
      if (generation !== refreshGeneration) return;
      get().applyCatalog(mapPluginSurfaceCatalog(records));
    } catch (error: unknown) {
      if (generation !== refreshGeneration) return;
      logger.warn(`${PLUGIN_PAGES_LOG_TAG} plugin list unavailable`, { error: String(error) });
      // 读不到列表时按「没有插件位置」处理：宁可入口暂时消失，也不显示可能已停用的插件。
      get().applyCatalog(EMPTY_PLUGIN_SURFACE_CATALOG);
    }
  },

  applyCatalog: (catalog) =>
    set((state) => ({
      catalog,
      loaded: true,
      statuses: pruneStatuses(state.statuses, catalog),
    })),

  setStatus: (key, text) => set((state) => ({ statuses: { ...state.statuses, [key]: text } })),

  openPage: (key) => {
    useUiPreferences.getState().set(PREF_KEY_ACTIVE_PLUGIN_PAGE, key);
    set((state) => ({ activePageKey: key, pageRequestSeq: state.pageRequestSeq + 1 }));
  },
}));

/** 当前插件页键：内存里没有时取偏好（重启后恢复上次打开的插件页）。 */
export function selectActivePluginPageKey(state: PluginSurfaceCatalogState): string | null {
  return (
    state.activePageKey ?? useUiPreferences.getState().values[PREF_KEY_ACTIVE_PLUGIN_PAGE] ?? null
  );
}
