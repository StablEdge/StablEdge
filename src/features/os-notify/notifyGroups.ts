/**
 * 合并组（系统通知方案第 4 节）：同一组的提醒用同一个 tag 重发，标题写组里还没看的件数。
 *
 * 归零：点了通知、打开了对应页面、应用回到前台，件数清零并按 tag 撤回系统通知（需处理类的不在
 * 回到前台时撤回，它们处理完才撤）。撤回要传发送时的 target，所以这里记下最近一次的。
 */
import { retractDesktopNotification, type DesktopNotifyTarget } from "../../platform/notification";
import { registerOsNotifyReset } from "./osNotifyReset";

interface NotifyGroup {
  count: number;
  /** 最近一次到达（毫秒）。 */
  lastAt: number;
  target: DesktopNotifyTarget;
  /** 应用回到前台时一起归零（信息类）。 */
  clearOnForeground: boolean;
}

const groups = new Map<string, NotifyGroup>();

export interface GroupBump {
  tag: string;
  by: number;
  now: number;
  target: DesktopNotifyTarget;
  clearOnForeground: boolean;
  /** 距上次到达超过这么久就从头算（渠道来信 60 秒合并）；不给就一直累加到归零。 */
  windowMs?: number;
}

/** 组里来了新的，返回累加后的件数。 */
export function bumpGroup(bump: GroupBump): number {
  const current = groups.get(bump.tag);
  const expired =
    current !== undefined &&
    bump.windowMs !== undefined &&
    bump.now - current.lastAt > bump.windowMs;
  const base = current && !expired ? current.count : 0;
  const count = base + bump.by;
  groups.set(bump.tag, {
    count,
    lastAt: bump.now,
    target: bump.target,
    clearOnForeground: bump.clearOnForeground,
  });
  return count;
}

export function groupCount(tag: string): number {
  return groups.get(tag)?.count ?? 0;
}

/** 件数清零并撤回这一组的系统通知。 */
export function clearGroup(tag: string): void {
  const group = groups.get(tag);
  if (!group) return;
  groups.delete(tag);
  void retractDesktopNotification(tag, group.target);
}

/** 应用回到前台：信息类的组全部归零。 */
export function clearForegroundGroups(): void {
  for (const [tag, group] of [...groups]) {
    if (group.clearOnForeground) clearGroup(tag);
  }
}

/** 点了通知或应用内「查看」：目标相同的组归零。 */
export function clearGroupsForTarget(target: DesktopNotifyTarget): void {
  const key = JSON.stringify(target);
  for (const [tag, group] of [...groups]) {
    if (JSON.stringify(group.target) === key) clearGroup(tag);
  }
}

/** 某类组（按 tag 前缀）全部归零，如打开待办页时清新待办。 */
export function clearGroupsWithPrefix(prefix: string): void {
  for (const tag of [...groups.keys()]) {
    if (tag.startsWith(prefix)) clearGroup(tag);
  }
}

registerOsNotifyReset(() => groups.clear());
