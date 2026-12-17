import type {
  PluginI18n,
  PluginI18nLanguage,
  PluginI18nWorkspaceTitle,
} from "../../generated/commands";
import {
  PLUGIN_TYPE_INTEGRATION,
  PLUGIN_TYPE_KNOWLEDGE,
  PLUGIN_TYPE_SKILL,
  PLUGIN_TYPE_UTILITY,
  PLUGIN_TYPE_WORKSPACE,
  PLUGIN_TYPES,
  type PluginType,
} from "./constants";

export type { PluginI18n, PluginI18nLanguage, PluginI18nWorkspaceTitle };

/** Manifest 的最小展示切面；`PluginManifest` 结构上满足它。 */
export interface PluginDisplayManifest {
  name: string;
  display_name?: string | null;
  description?: string | null;
  plugin_type?: string | null;
  i18n?: PluginI18n | null;
  contributions?: {
    workspaces?: Array<{ id: string }>;
    knowledge_providers?: unknown[];
    skills?: unknown[];
  } | null;
  workspaces?: Array<{ id: string }>;
  requested_permissions?: Array<{ permission: string }>;
}

function languageOnly(locale: string): string {
  const index = locale.indexOf("-");
  return index === -1 ? locale : locale.slice(0, index);
}

/** Pick one independent language entry; never merge across languages. */
export function pickI18nEntry(
  i18n: PluginI18n | null | undefined,
  appLocale: string,
): PluginI18nLanguage | null {
  if (!i18n?.languages?.length) return null;
  const exact = i18n.languages.find((entry) => entry.locale === appLocale);
  if (exact) return exact;
  const lang = languageOnly(appLocale);
  const byLang = i18n.languages.find((entry) => entry.locale === lang);
  if (byLang) return byLang;
  return i18n.languages.find((entry) => entry.locale === i18n.default_locale) ?? null;
}

export function resolvePluginDisplayName(
  manifest: PluginDisplayManifest,
  appLocale: string,
): string {
  const entry = pickI18nEntry(manifest.i18n, appLocale);
  const fromEntry = entry?.display_name?.trim();
  if (fromEntry) return fromEntry;
  const fromRoot = manifest.display_name?.trim();
  if (fromRoot) return fromRoot;
  return manifest.name;
}

export function resolveDescription(manifest: PluginDisplayManifest, appLocale: string): string {
  const entry = pickI18nEntry(manifest.i18n, appLocale);
  const fromEntry = entry?.description?.trim();
  if (fromEntry) return fromEntry;
  return manifest.description?.trim() ?? "";
}

/** `ui.set_title` 运行时覆盖恒优先于包内静态标题（方案 §5.3）。 */
export function resolveWorkspaceTitle(
  workspace: { id: string; title: string },
  i18n: PluginI18n | null | undefined,
  appLocale: string,
  titleOverride?: string | null,
): string {
  const override = titleOverride?.trim();
  if (override) return override;
  const entry = pickI18nEntry(i18n, appLocale);
  const fromEntry = entry?.workspaces?.[workspace.id]?.title?.trim();
  if (fromEntry) return fromEntry;
  return workspace.title;
}

export function resolvePluginType(manifest: PluginDisplayManifest): PluginType {
  const declared = manifest.plugin_type;
  if (declared && (PLUGIN_TYPES as readonly string[]).includes(declared)) {
    return declared as PluginType;
  }
  const workspaces = manifest.contributions?.workspaces ?? manifest.workspaces ?? [];
  if (workspaces.length > 0) return PLUGIN_TYPE_WORKSPACE;
  if ((manifest.contributions?.knowledge_providers ?? []).length > 0) {
    return PLUGIN_TYPE_KNOWLEDGE;
  }
  if ((manifest.contributions?.skills ?? []).length > 0) return PLUGIN_TYPE_SKILL;
  const permissions = new Set(
    (manifest.requested_permissions ?? []).map((item) => item.permission),
  );
  if (permissions.has("service.invoke") || permissions.has("net.fetch")) {
    return PLUGIN_TYPE_INTEGRATION;
  }
  return PLUGIN_TYPE_UTILITY;
}

export function listSupportedLanguageLabels(i18n: PluginI18n | null | undefined): string[] {
  if (!i18n?.languages?.length) return [];
  return i18n.languages.map((entry) => entry.label.trim()).filter((label) => label.length > 0);
}
