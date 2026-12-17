import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PREF_KEY_PLUGIN_NAV_HIDDEN } from "./constants";
import { parseHiddenPluginNavKeys, type PluginPageEntry } from "./pluginSurfaceCatalog";
import { usePluginSurfaceCatalogStore } from "./pluginSurfaceCatalogStore";

/** 导航上可见的插件页：去掉用户在设置里隐藏的。顺序按插件 id，排在全部内置入口之后。 */
export function useVisiblePluginPages(): PluginPageEntry[] {
  const pages = usePluginSurfaceCatalogStore((state) => state.catalog.pages);
  const hiddenRaw = useUiPreferences((state) => state.values[PREF_KEY_PLUGIN_NAV_HIDDEN]);
  const hidden = parseHiddenPluginNavKeys(hiddenRaw);
  return pages
    .filter((entry) => !hidden.has(entry.key))
    .sort((a, b) => a.pluginId.localeCompare(b.pluginId));
}
