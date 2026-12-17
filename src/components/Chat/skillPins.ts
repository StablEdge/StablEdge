/**
 * `/` 技能菜单的置顶：按技能名存成 JSON 数组，放在现有的 UI 偏好库（`useUiPreferences`，
 * 宿主 `ui_pref_*` 命令落 SQLite，按账号隔离），不新增宿主命令。
 *
 * - 读：坏数据 / 非字符串项一律忽略；已经不存在的技能名在排序时自然被忽略（只按当前列表排）。
 *   不在切换时清理：菜单只拿得到过滤后的列表，拿它当「全部技能」会误删被过滤掉的置顶项；
 *   暂时不可用的技能（如插件未启用）重新出现时也应仍是置顶。
 * - 排：置顶的排最前，组内（置顶组 / 其余）保持原顺序；输入过滤先于排序，置顶也受过滤影响。
 */
import { useCallback, useMemo } from "react";
import { useUiPreferences } from "../../stores/uiPreferencesStore";

export const PREF_KEY_COMPOSER_PINNED_SKILLS = "composer.skillMenu.pinned";

/** 偏好库里的原始字符串 → 去重后的技能名数组；缺失或无法解析时为空。 */
export function parsePinnedSkills(raw: string | undefined): string[] {
  if (!raw) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const names = value.filter((item): item is string => typeof item === "string" && item !== "");
  return [...new Set(names)];
}

/** 切换一项的置顶状态。 */
export function togglePinnedSkill(pinned: readonly string[], name: string): string[] {
  return pinned.includes(name) ? pinned.filter((item) => item !== name) : [...pinned, name];
}

/** 置顶的排前面，两组内部都保持传入顺序（稳定分组，不按置顶先后重排）。 */
export function orderSkillsByPins<T extends { name: string }>(
  skills: readonly T[],
  pinned: ReadonlySet<string>,
): T[] {
  if (pinned.size === 0) return [...skills];
  const top: T[] = [];
  const rest: T[] = [];
  for (const skill of skills) (pinned.has(skill.name) ? top : rest).push(skill);
  return [...top, ...rest];
}

export interface SkillPinsHandle {
  pinned: ReadonlySet<string>;
  toggle: (name: string) => void;
}

/** 当前账号的置顶技能；菜单（图钉）与自动补全（排序）读同一份偏好。 */
export function useSkillPins(): SkillPinsHandle {
  const raw = useUiPreferences((s) => s.values[PREF_KEY_COMPOSER_PINNED_SKILLS]);
  const setPref = useUiPreferences((s) => s.set);
  const list = useMemo(() => parsePinnedSkills(raw), [raw]);
  const pinned = useMemo(() => new Set(list), [list]);
  const toggle = useCallback(
    (name: string) =>
      setPref(PREF_KEY_COMPOSER_PINNED_SKILLS, JSON.stringify(togglePinnedSkill(list, name))),
    [list, setPref],
  );
  return { pinned, toggle };
}
