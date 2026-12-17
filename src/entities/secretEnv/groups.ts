/**
 * 密钥变量命名组（Q-84）的前端纯函数：从列表条目还原组、组名比较、入组预检、卡片默认组名。
 *
 * 宿主列表条目已按组表填好 `group`（组名）与 `groupId`；组空了宿主会自动删除，所以条目就能还原
 * 全部组，Tauri 列表命令不另返回组表。组名比较大小写不敏感，与宿主 `group::fold` 同口径；
 * 上限来自协议常量（secret-env-v1 的 x-constants）。
 */
import type { SecretEnvEntry } from "../../generated/commands";
import {
  SECRET_ENV_GROUP_MAX,
  SECRET_ENV_GROUP_NAME_MAX_CHARS,
} from "../../generated/secretEnvProtocol";

export interface SecretEnvGroupView {
  id: string;
  name: string;
  entries: SecretEnvEntry[];
}

export const foldGroupName = (name: string) => name.trim().toLowerCase();

/** 按组归并条目（组按第一次出现的顺序），组外条目单列。 */
export function groupEntries(entries: SecretEnvEntry[]): {
  groups: SecretEnvGroupView[];
  ungrouped: SecretEnvEntry[];
} {
  const groups = new Map<string, SecretEnvGroupView>();
  const ungrouped: SecretEnvEntry[] = [];
  for (const entry of entries) {
    const name = entry.group?.trim();
    if (!name) {
      ungrouped.push(entry);
      continue;
    }
    const key = foldGroupName(name);
    const group = groups.get(key) ?? { id: entry.groupId ?? "", name, entries: [] };
    group.entries.push(entry);
    groups.set(key, group);
  }
  return { groups: [...groups.values()], ungrouped };
}

/** 把 `names` 放进组 `group` 后的成员数（已在组里的不重复计）；组名为空返回 0。 */
export function membersAfterJoin(entries: SecretEnvEntry[], group: string, names: string[]) {
  const wanted = foldGroupName(group);
  if (!wanted) return 0;
  const members = entries
    .filter((entry) => foldGroupName(entry.group ?? "") === wanted)
    .map((entry) => entry.name);
  return new Set([...members, ...names]).size;
}

/** 放进去会超过每组上限：卡片与设置页据此禁用保存 / 置灰选项，宿主另有 `SECRET_ENV_GROUP_FULL` 兜底。 */
export const groupWouldOverflow = (entries: SecretEnvEntry[], group: string, names: string[]) =>
  membersAfterJoin(entries, group, names) > SECRET_ENV_GROUP_MAX;

/** 录入卡默认组名：agent 的建议优先，多个变量时用 `A + B` 连起来；按字符截到组名上限。 */
export function defaultGroupName(names: string[], suggested?: string): string {
  const raw = suggested?.trim() || (names.length > 1 ? names.join(" + ") : "");
  return Array.from(raw).slice(0, SECRET_ENV_GROUP_NAME_MAX_CHARS).join("").trim();
}
