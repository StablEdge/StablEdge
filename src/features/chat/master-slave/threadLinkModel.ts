/**
 * 主从关系的纯函数：查询、合法性预判、写命令返回后的本地合并。
 * 与 store 分开，便于左栏 / 标签栏 / 右键菜单复用和单测。
 */
import type { ThreadLinkGroup } from "./threadLinkApi";
import { MERGE_REASON, THREAD_LINK_MAX_SLAVES } from "./constants";

export type ThreadLinkGroups = Readonly<Record<string, ThreadLinkGroup>>;

export interface MergeVerdict {
  ok: boolean;
  /** chat 命名空间文案 key，ok=false 时给出。 */
  reasonKey?: string;
}

export function indexGroups(list: readonly ThreadLinkGroup[]): Record<string, ThreadLinkGroup> {
  const out: Record<string, ThreadLinkGroup> = {};
  for (const group of list) out[group.master_thread_id] = sortSlaves(group);
  return out;
}

function sortSlaves(group: ThreadLinkGroup): ThreadLinkGroup {
  const slaves = [...group.slaves].sort((a, b) => a.sort_order - b.sort_order);
  return { ...group, slaves };
}

/** 线程所属主对话 id；不是从对话时返回 null。 */
export function masterOf(groups: ThreadLinkGroups, threadId: string): string | null {
  for (const group of Object.values(groups)) {
    if (group.slaves.some((slave) => slave.thread_id === threadId)) return group.master_thread_id;
  }
  return null;
}

export function isMaster(groups: ThreadLinkGroups, threadId: string): boolean {
  return (groups[threadId]?.slaves.length ?? 0) > 0;
}

export function slaveIdsOf(groups: ThreadLinkGroups, masterId: string): string[] {
  return groups[masterId]?.slaves.map((slave) => slave.thread_id) ?? [];
}

/** 线程所在的组（主或从均可）。 */
export function groupOf(groups: ThreadLinkGroups, threadId: string): ThreadLinkGroup | null {
  const direct = groups[threadId];
  if (direct && direct.slaves.length > 0) return direct;
  const master = masterOf(groups, threadId);
  return master ? (groups[master] ?? null) : null;
}

/** 所有从对话 id（左栏据此把从对话从根层 / 分组里剔除）。 */
export function allSlaveIds(groups: ThreadLinkGroups): Set<string> {
  const out = new Set<string>();
  for (const group of Object.values(groups)) {
    for (const slave of group.slaves) out.add(slave.thread_id);
  }
  return out;
}

/**
 * 前端预判「把 source 设为 target 的从对话」是否合法，与宿主错误码同口径；
 * 宿主仍是最终裁决，这里只用于拖拽时标红和提示。
 */
export function canLink(
  groups: ThreadLinkGroups,
  sourceId: string,
  targetId: string,
): MergeVerdict {
  if (sourceId === targetId) return { ok: false, reasonKey: MERGE_REASON.SELF };
  if (masterOf(groups, sourceId) === targetId)
    return { ok: false, reasonKey: MERGE_REASON.ALREADY };
  if (masterOf(groups, targetId) !== null || isMaster(groups, sourceId)) {
    return { ok: false, reasonKey: MERGE_REASON.DEPTH };
  }
  if ((groups[targetId]?.slaves.length ?? 0) >= THREAD_LINK_MAX_SLAVES) {
    return { ok: false, reasonKey: MERGE_REASON.LIMIT };
  }
  return { ok: true };
}

/** 写命令返回新组后合并进本地：组内出现的线程从其它组里摘掉，`dropMasters` 一并移除。 */
export function applyGroup(
  groups: ThreadLinkGroups,
  group: ThreadLinkGroup,
  dropMasters: readonly string[] = [],
): Record<string, ThreadLinkGroup> {
  const members = new Set([group.master_thread_id, ...group.slaves.map((s) => s.thread_id)]);
  const out: Record<string, ThreadLinkGroup> = {};
  for (const [masterId, current] of Object.entries(groups)) {
    if (members.has(masterId) || dropMasters.includes(masterId)) continue;
    const slaves = current.slaves.filter((slave) => !members.has(slave.thread_id));
    if (slaves.length > 0) out[masterId] = { ...current, slaves };
  }
  if (group.slaves.length > 0) out[group.master_thread_id] = sortSlaves(group);
  return out;
}

export function withoutSlave(
  groups: ThreadLinkGroups,
  slaveId: string,
): Record<string, ThreadLinkGroup> {
  const out: Record<string, ThreadLinkGroup> = {};
  for (const [masterId, group] of Object.entries(groups)) {
    const slaves = group.slaves.filter((slave) => slave.thread_id !== slaveId);
    if (slaves.length > 0) out[masterId] = { ...group, slaves };
  }
  return out;
}

export function withoutMaster(
  groups: ThreadLinkGroups,
  masterId: string,
): Record<string, ThreadLinkGroup> {
  const { [masterId]: _removed, ...rest } = groups;
  return rest;
}
