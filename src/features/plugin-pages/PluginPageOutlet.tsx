import type { SidebarTab } from "../../components/Layout/layoutPrefs";
import { PLUGIN_PAGE_FALLBACK_TAB, PLUGIN_PAGE_TAB } from "./constants";
import {
  selectActivePluginPageKey,
  usePluginSurfaceCatalogStore,
} from "./pluginSurfaceCatalogStore";
import { PluginPageView } from "./PluginPageView";

export interface PluginPageOutletProps {
  activeTab: SidebarTab;
  setActiveTab: (tab: SidebarTab) => void;
}

/**
 * `AppLayout` 一级页面容器里的插件整页挂载点。不在插件页、或目标页已不可用时渲染空；
 * 回到默认页由 `usePluginSurfaceController` 负责，这里只保证不会渲染已停用插件的 iframe。
 */
export function PluginPageOutlet({ activeTab, setActiveTab }: PluginPageOutletProps) {
  const activeKey = usePluginSurfaceCatalogStore(selectActivePluginPageKey);
  const entry = usePluginSurfaceCatalogStore((state) =>
    state.catalog.pages.find((candidate) => candidate.key === activeKey),
  );
  if (activeTab !== PLUGIN_PAGE_TAB || !entry) return null;
  return (
    <PluginPageView
      key={entry.key}
      entry={entry}
      onClose={() => setActiveTab(PLUGIN_PAGE_FALLBACK_TAB)}
    />
  );
}
