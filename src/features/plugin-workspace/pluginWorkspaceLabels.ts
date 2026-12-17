import { pluginDisplayName } from "../../entities/knowledge-plugin/display";
import {
  pickI18nEntry,
  resolveWorkspaceTitle,
  type PluginI18n,
} from "../../entities/knowledge-plugin/i18n";
import { fetchPluginI18nMessages } from "../../platform/pluginWorkspace";
import type { ActivatablePlugin } from "./pluginActivationStore";
import type { AvailablePluginWorkspace } from "./pluginWorkspaceStore";

/** 插件展示名（当前语言条目 → 根 display_name → manifest name）。 */
export function pluginLabel(definition: AvailablePluginWorkspace, appLocale: string): string {
  return pluginDisplayName(
    {
      name: definition.pluginName,
      displayName: definition.pluginDisplayName ?? undefined,
      i18n: definition.i18n ?? undefined,
    },
    appLocale,
  );
}

export function activatableLabel(plugin: ActivatablePlugin, appLocale: string): string {
  return pluginDisplayName(
    {
      name: plugin.pluginName,
      displayName: plugin.pluginDisplayName ?? undefined,
      i18n: plugin.i18n ?? undefined,
    },
    appLocale,
  );
}

/**
 * 插件实际生效的语言：命中的独立语言条目，未声明 I18N 时按宿主语言原样传递。
 * Bridge 下发 `messages` 时按它取包内词条。
 */
export function resolvedPluginLocale(
  definition: Pick<PluginI18nSource, "i18n">,
  appLocale: string,
): string {
  return pickI18nEntry(definition.i18n, appLocale)?.locale ?? appLocale;
}

/** 加载插件词条所需的最小信息；Workspace 定义与顶栏条目都满足。 */
export interface PluginI18nSource {
  pluginId: string;
  i18n?: PluginI18n | null;
}

export interface PluginMessageBundle {
  locale: string;
  messages: Record<string, string>;
}

/**
 * 取该插件当前语言的私有 UI 词条。读失败一律降级为空词表，
 * 由插件自己按 key 兜底——绝不回落到宿主词条。
 */
export async function loadPluginMessages(
  definition: PluginI18nSource,
  appLocale: string,
): Promise<PluginMessageBundle> {
  const locale = resolvedPluginLocale(definition, appLocale);
  try {
    const bundle = await fetchPluginI18nMessages(definition.pluginId, locale);
    return { locale: bundle.locale, messages: bundle.messages as Record<string, string> };
  } catch {
    return { locale, messages: {} };
  }
}

/** 工作区标题：`ui.setTitle` 覆盖 > 当前语言条目 > manifest 静态标题。 */
export function workspaceTitle(
  definition: AvailablePluginWorkspace,
  appLocale: string,
  titleOverride?: string | null,
): string {
  return resolveWorkspaceTitle(definition.workspace, definition.i18n, appLocale, titleOverride);
}
