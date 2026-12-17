import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { SettingsSection, SettingsToggleRow } from "../settings/ui/SettingsRows";
import { PREF_KEY_PLUGIN_NAV_HIDDEN } from "./constants";
import { parseHiddenPluginNavKeys, serializeHiddenPluginNavKeys } from "./pluginSurfaceCatalog";
import { usePluginSurfaceCatalogStore } from "./pluginSurfaceCatalogStore";
import { pluginOwnerLabel, pluginPageTitle } from "./pluginSurfaceLabels";

/**
 * 设置里的「左侧导航中的插件入口」：逐个开关插件页入口。只影响导航显示，
 * 不停用插件、不影响内置入口；没有插件声明一级页时整节不显示。
 */
export function PluginNavVisibilitySettings() {
  const { t, i18n } = useTranslation("shell");
  const pages = usePluginSurfaceCatalogStore((state) => state.catalog.pages);
  const loaded = usePluginSurfaceCatalogStore((state) => state.loaded);
  const hiddenRaw = useUiPreferences((state) => state.values[PREF_KEY_PLUGIN_NAV_HIDDEN]);
  const setPref = useUiPreferences((state) => state.set);

  useEffect(() => {
    if (!loaded) void usePluginSurfaceCatalogStore.getState().refresh();
  }, [loaded]);

  if (pages.length === 0) return null;
  const hidden = parseHiddenPluginNavKeys(hiddenRaw);

  const toggle = (key: string, visible: boolean) => {
    const next = new Set(hidden);
    if (visible) next.delete(key);
    else next.add(key);
    setPref(PREF_KEY_PLUGIN_NAV_HIDDEN, serializeHiddenPluginNavKeys(next));
  };

  return (
    <SettingsSection
      title={t("pluginNav.settingsTitle")}
      description={t("pluginNav.settingsDescription")}
    >
      {pages.map((entry) => {
        const title = pluginPageTitle(entry, i18n.language);
        return (
          <SettingsToggleRow
            key={entry.key}
            title={title}
            description={pluginOwnerLabel(entry, i18n.language)}
            checked={!hidden.has(entry.key)}
            ariaLabel={t("pluginNav.toggleAria", { title })}
            onChange={(visible) => toggle(entry.key, visible)}
          />
        );
      })}
    </SettingsSection>
  );
}
