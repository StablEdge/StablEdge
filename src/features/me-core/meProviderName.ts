/**
 * 服务商显示名跟界面语言走（P-026）。
 *
 * 现在从预设新建时不传 name，MH 读回来的 name 会回退成 provider id；老配置里存的是当时那种语言的预设名
 * （多半是中文）。显示时：
 * - 名字为空、等于 provider id、等于这家预设任一语种的名字（MH `display_names`），或等于当前语种的 `label`：
 *   当作自动带出的名字，按当前界面语言取预设名；
 * - 其余当作用户自己起的名字，原样显示。
 *
 * 取名顺序：`display_names` 里当前语种的精确键 → `label`（MH 已按界面语言挑好：zh* 用中文，其余用英文）。
 * 老 wheel 没有 `display_names` 时只认 `label`，和以前的行为一样。不按服务商写分支。
 *
 * 没有预设的自定义类型：用户没填名字时存的是类型 id（`meProviderSetup`），显示时换成这个类型在当前界面语言下的
 * 名字（MH 类型列表的 `label`，已按界面语言返回）；不把某一种语言的名字存死（维护者 12-14 定）。
 */
import type { MeProvider } from "./meCoreTypes";
import type { MePreset } from "./model-config/mePresetTypes";

type NamedProvider = Pick<MeProvider, "id" | "name"> & Partial<Pick<MeProvider, "type">>;
type NamedPreset = Pick<MePreset, "label" | "display_names">;

function isAutoName(name: string, id: string, preset: NamedPreset): boolean {
  if (!name || name === id || name === preset.label) return true;
  return Object.values(preset.display_names ?? {}).includes(name);
}

export function providerDisplayName(
  provider: NamedProvider,
  preset: NamedPreset | null | undefined,
  language: string,
  typeLabel?: string | null,
): string {
  const name = (provider.name ?? "").trim();
  if (preset && isAutoName(name, provider.id, preset)) {
    return preset.display_names?.[language] || preset.label || name || provider.id;
  }
  if (!preset && typeLabel && (!name || name === provider.type)) return typeLabel;
  return name || provider.id;
}
