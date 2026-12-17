/**
 * 插件编辑器「记住我的选择」（`files.pluginEditorChoices`，本机 UI 偏好，按扩展名）。
 *
 * - 值为 `plugin:<pluginId>/<editorId>`，或 `default`（用默认方式打开、不再提示）。
 * - 只对内置不支持的扩展名生效（由 `resolveOpenAction` 保证）；插件停用 / 卸载后
 *   记住的插件项不在候选里，解析时视为没记住，重新弹提示框。
 * - 结构版本不符或 JSON 损坏时整体回到空，不抛错。
 */
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { isPluginChoice, type PluginChoice } from "../open-with/openWithTypes";
import {
  PLUGIN_EDITOR_PREFS_VERSION,
  PLUGIN_EDITOR_REMEMBER_DEFAULT,
  PREF_KEY_PLUGIN_EDITOR_CHOICES,
} from "./pluginEditorConstants";

export type PluginEditorRemembered = PluginChoice | typeof PLUGIN_EDITOR_REMEMBER_DEFAULT;

export interface PluginEditorPrefs {
  v: number;
  exts: Record<string, PluginEditorRemembered>;
}

export function emptyPluginEditorPrefs(): PluginEditorPrefs {
  return { v: PLUGIN_EDITOR_PREFS_VERSION, exts: {} };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRemembered(value: unknown): value is PluginEditorRemembered {
  return (
    typeof value === "string" && (value === PLUGIN_EDITOR_REMEMBER_DEFAULT || isPluginChoice(value))
  );
}

export function parsePluginEditorPrefs(raw: string | undefined): PluginEditorPrefs {
  const prefs = emptyPluginEditorPrefs();
  if (!raw) return prefs;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return prefs;
  }
  if (!isRecord(data) || data.v !== PLUGIN_EDITOR_PREFS_VERSION || !isRecord(data.exts)) {
    return prefs;
  }
  for (const [ext, value] of Object.entries(data.exts)) {
    if (isRemembered(value)) prefs.exts[ext.toLowerCase()] = value;
  }
  return prefs;
}

export function readPluginEditorPrefs(): PluginEditorPrefs {
  return parsePluginEditorPrefs(useUiPreferences.getState().values[PREF_KEY_PLUGIN_EDITOR_CHOICES]);
}

export function rememberedForExt(ext: string): PluginEditorRemembered | null {
  return readPluginEditorPrefs().exts[ext.toLowerCase()] ?? null;
}

export function rememberPluginEditorChoice(ext: string, value: PluginEditorRemembered): void {
  if (!ext) return;
  const prefs = readPluginEditorPrefs();
  const next: PluginEditorPrefs = { ...prefs, exts: { ...prefs.exts, [ext.toLowerCase()]: value } };
  useUiPreferences.getState().set(PREF_KEY_PLUGIN_EDITOR_CHOICES, JSON.stringify(next));
}
