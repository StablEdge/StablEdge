import { useEffect } from "react";
import type { SidebarTab } from "../../components/Layout/layoutPrefs";
import { listenPluginLifecycleEvent } from "../../platform/listen";
import { useFocusedInterval } from "../../shared/hooks/useFocusedInterval";
import { installPluginChipDrag } from "../chat/plugin-chip-drag";
import { TEAM_PLUGIN_ACCOUNT } from "../../flavor/teamPluginAccount";
import { installAgentLiteEventSink } from "../plugin-workspace/agentLite";
import { installChatChipBridgeHandler } from "../plugin-workspace/chatChip";
import {
  PLUGIN_PAGE_FALLBACK_TAB,
  PLUGIN_PAGE_TAB,
  PLUGIN_SURFACE_CATALOG_POLL_MS,
} from "./constants";
import {
  selectActivePluginPageKey,
  usePluginSurfaceCatalogStore,
} from "./pluginSurfaceCatalogStore";
import { pluginPageCapabilities } from "./pluginPageAgent";
import { installProfileStatusHandler } from "./profileStatus";
import { installWorkerLifecycleRelay } from "./workerLifecycleRelay";
import { installWorkerProgressRelay } from "./workerProgressRelay";

function refreshCatalog(): void {
  void usePluginSurfaceCatalogStore.getState().refresh();
}

/**
 * 插件一级页与信息条的控制器，整个主窗口只挂一份（随常驻的左侧导航）：
 *
 * - 拉插件列表并跟随 `plugin_lifecycle_changed` 刷新，停用 / 卸载后入口与信息条立即消失；
 * - 在 surface router 上注册 `profile.set_status`；
 * - 在 surface router 上注册 `account.*` 并推 `account.changed`（Q459，plugin-account；只团队版，经形态模块表）；
 * - 在 surface router 与窗口中继上注册 `chat.insert_chip`（插件对话包裹，plugin-workspace/chatChip）；
 * - 把宿主的 Worker 运行状态转成 `worker.lifecycle_changed` 发给同插件的界面实例（#10b）；
 * - 把宿主的 Worker 进度转成 `worker.progress`，只发给发起调用的那个界面实例（0.4.5）；
 * - 在 surface router 上注册 `chat.chip_drag`（插件包裹拖进输入框，0.4.6）；
 * - 装上 `agent.lite.run` 事件出口（发给发起那一轮的界面实例；整页实例的授权按整页目录查）；
 * - 别处（信息条菜单）请求打开插件页时切到插件页；
 * - 当前停在插件页而该页已不可用时，回到默认页。
 */
export function usePluginSurfaceController(
  activeTab: SidebarTab,
  setActiveTab: (tab: SidebarTab) => void,
): void {
  useEffect(() => {
    refreshCatalog();
    // 订阅失败（非 Tauri 环境）时只剩轮询兜底，不让拒绝冒成未处理异常。
    const off = listenPluginLifecycleEvent(refreshCatalog).catch(() => null);
    return () => {
      void off.then((dispose) => dispose?.());
    };
  }, []);
  useFocusedInterval(refreshCatalog, PLUGIN_SURFACE_CATALOG_POLL_MS);

  useEffect(() => installProfileStatusHandler(), []);
  useEffect(() => TEAM_PLUGIN_ACCOUNT.installPluginAccount(), []);
  useEffect(() => installChatChipBridgeHandler(), []);
  useEffect(() => installWorkerLifecycleRelay(), []);
  useEffect(() => installWorkerProgressRelay(), []);
  useEffect(() => installAgentLiteEventSink({ pageCapabilities: pluginPageCapabilities }), []);
  useEffect(() => installPluginChipDrag(), []);

  const pageRequestSeq = usePluginSurfaceCatalogStore((state) => state.pageRequestSeq);
  useEffect(() => {
    if (pageRequestSeq > 0) setActiveTab(PLUGIN_PAGE_TAB);
  }, [pageRequestSeq, setActiveTab]);

  const loaded = usePluginSurfaceCatalogStore((state) => state.loaded);
  const pages = usePluginSurfaceCatalogStore((state) => state.catalog.pages);
  const activeKey = usePluginSurfaceCatalogStore(selectActivePluginPageKey);
  useEffect(() => {
    if (!loaded || activeTab !== PLUGIN_PAGE_TAB) return;
    if (!pages.some((entry) => entry.key === activeKey)) setActiveTab(PLUGIN_PAGE_FALLBACK_TAB);
  }, [loaded, activeTab, pages, activeKey, setActiveTab]);
}
