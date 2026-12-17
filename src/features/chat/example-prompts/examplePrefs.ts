/**
 * 示例卡的偏好（设置 › 通用 › 对话 ›「新对话示例卡」，方案 §4.4）。
 *
 * 存 ui_pref 通用键值表：开关值为 "1" / "0"，缺省视为开启；已藏卡片存 JSON 字符串数组。
 * 插件：总开关 `examples.plugins`，按插件逐个 `examples.plugin.<pluginId>`。
 * 插件之间的先后由宿主排。
 */
import { useMemo } from "react";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";

/** 总开关：关掉后空白新对话不显示示例卡。 */
export const PREF_KEY_EXAMPLES_SHOW = "examples.show";
/** 「显示更多示例」（Q9）：关掉就只有一排、没有模糊。 */
export const PREF_KEY_EXAMPLES_MORE = "examples.more";
/** 待办卡：关掉后第一张不再放待办，由插件和预置补上。 */
export const PREF_KEY_EXAMPLES_TODO = "examples.todo";
/** 允许插件提供卡片：关掉后所有插件卡都不放。 */
export const PREF_KEY_EXAMPLES_PLUGINS = "examples.plugins";
/** 用户藏掉的卡片 id 列表。 */
export const PREF_KEY_EXAMPLES_HIDDEN = "examples.hidden";
const PREF_KEY_EXAMPLES_PLUGIN_PREFIX = "examples.plugin.";

export type ExampleTogglePrefKey =
  | typeof PREF_KEY_EXAMPLES_SHOW
  | typeof PREF_KEY_EXAMPLES_MORE
  | typeof PREF_KEY_EXAMPLES_TODO
  | typeof PREF_KEY_EXAMPLES_PLUGINS;

const PREF_ON = "1";
const PREF_OFF = "0";
const EMPTY_LIST = "[]";

export function isExamplePrefOn(value: string | undefined): boolean {
  return value !== PREF_OFF;
}

export function useExampleTogglePref(key: ExampleTogglePrefKey): boolean {
  return useUiPreferences((s) => isExamplePrefOn(s.values[key]));
}

export function setExampleTogglePref(key: ExampleTogglePrefKey, enabled: boolean): void {
  useUiPreferences.getState().set(key, enabled ? PREF_ON : PREF_OFF);
}

/** 解析已藏列表；坏数据当作空列表，不让一条坏偏好把示例卡整块弄没。 */
export function parseHiddenCards(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

export function useHiddenExampleCards(): ReadonlySet<string> {
  const raw = useUiPreferences((s) => s.values[PREF_KEY_EXAMPLES_HIDDEN]);
  return useMemo(() => new Set(parseHiddenCards(raw)), [raw]);
}

export function hideExampleCard(id: string): void {
  const store = useUiPreferences.getState();
  const current = parseHiddenCards(store.values[PREF_KEY_EXAMPLES_HIDDEN]);
  if (current.includes(id)) return;
  store.set(PREF_KEY_EXAMPLES_HIDDEN, JSON.stringify([...current, id]));
}

export function restoreHiddenExampleCards(): void {
  useUiPreferences.getState().set(PREF_KEY_EXAMPLES_HIDDEN, EMPTY_LIST);
}

export function pluginExamplePrefKey(pluginId: string): string {
  return `${PREF_KEY_EXAMPLES_PLUGIN_PREFIX}${pluginId}`;
}

/** 在设置或卡片菜单里单独关掉的插件。 */
export function pluginsTurnedOff(values: Readonly<Record<string, string>>): ReadonlySet<string> {
  const off = new Set<string>();
  for (const [key, value] of Object.entries(values)) {
    if (key.startsWith(PREF_KEY_EXAMPLES_PLUGIN_PREFIX) && !isExamplePrefOn(value)) {
      off.add(key.slice(PREF_KEY_EXAMPLES_PLUGIN_PREFIX.length));
    }
  }
  return off;
}

export function setPluginExamplePref(pluginId: string, enabled: boolean): void {
  useUiPreferences.getState().set(pluginExamplePrefKey(pluginId), enabled ? PREF_ON : PREF_OFF);
}
