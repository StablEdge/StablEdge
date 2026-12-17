import { pluginDisplayName } from "../../entities/knowledge-plugin/display";
import type { PluginPageEntry, PluginSurfaceOwner } from "./pluginSurfaceCatalog";

/** 插件展示名（当前语言条目 → 根 display_name → manifest name）。 */
export function pluginOwnerLabel(owner: PluginSurfaceOwner, appLocale: string): string {
  return pluginDisplayName(
    {
      name: owner.pluginName,
      displayName: owner.pluginDisplayName ?? undefined,
      i18n: owner.i18n ?? undefined,
    },
    appLocale,
  );
}

/**
 * 一级导航与整页标题：manifest `pages[].title`。语言包目前只覆盖 workspace 标题，
 * pages 标题按清单原文显示；空标题回退插件名，导航上不会出现空白行。
 */
export function pluginPageTitle(entry: PluginPageEntry, appLocale: string): string {
  return entry.page.title.trim() || pluginOwnerLabel(entry, appLocale);
}
