/**
 * 左栏主从分组的纯函数。
 *
 * - 同项目的组：主对话留在原位置（根层或所在分组），从对话从列表里剔掉，改挂在主对话下面；
 *   主对话行排在该列表最上方（早于用户置顶），多个主对话按组内最近活动排序。
 * - 跨项目的组（只看宿主给的 `cross_workspace`）：主对话和从对话都从各自项目里剔掉，
 *   在项目列表里单独占一行「主从组」，排在置顶项目之后、普通项目之前。
 * - 主对话不在已载入的对话里时，这一组按没有关系处理，免得从对话凭空消失。
 */
import type { Thread } from "../../../../entities/chat/types";
import type { ThreadLinkGroup } from "../threadLinkApi";
import type { ThreadLinkGroups } from "../threadLinkModel";

export interface CrossLinkGroup {
  group: ThreadLinkGroup;
  master: Thread;
  /** 按宿主 sort_order 排好的从对话（只含已载入的）。 */
  slaves: Thread[];
  /** 组内最近一次活动（主、从对话 updatedAt 的最大值）。 */
  activity: number;
}

export interface SidebarLinkView {
  /** 去掉从对话、跨项目组成员后，参与常规分桶的对话。 */
  visibleThreads: Thread[];
  crossGroups: CrossLinkGroup[];
  /** 主对话 id → 组内最近活动。 */
  activity: Record<string, number>;
}

/** 已载入的从对话，保持宿主排序。 */
export function linkedSlaves(group: ThreadLinkGroup, threadById: ReadonlyMap<string, Thread>) {
  const out: Thread[] = [];
  for (const slave of group.slaves) {
    const thread = threadById.get(slave.thread_id);
    if (thread) out.push(thread);
  }
  return out;
}

function activityOf(master: Thread, slaves: readonly Thread[]): number {
  return slaves.reduce((latest, thread) => Math.max(latest, thread.updatedAt), master.updatedAt);
}

export function groupThreadsByLink(
  threads: readonly Thread[],
  groups: ThreadLinkGroups,
): SidebarLinkView {
  const threadById = new Map(threads.map((thread) => [thread.id, thread]));
  const hidden = new Set<string>();
  const crossGroups: CrossLinkGroup[] = [];
  const activity: Record<string, number> = {};
  for (const group of Object.values(groups)) {
    const master = threadById.get(group.master_thread_id);
    if (!master || group.slaves.length === 0) continue;
    const slaves = linkedSlaves(group, threadById);
    for (const slave of group.slaves) hidden.add(slave.thread_id);
    activity[master.id] = activityOf(master, slaves);
    if (group.cross_workspace) {
      hidden.add(master.id);
      crossGroups.push({ group, master, slaves, activity: activity[master.id] });
    }
  }
  crossGroups.sort((a, b) => b.activity - a.activity);
  const visibleThreads = hidden.size
    ? threads.filter((thread) => !hidden.has(thread.id))
    : [...threads];
  return { visibleThreads, crossGroups, activity };
}

/** 一列对话里拆出同项目主对话（置顶在最前），其余照常排序。 */
export function splitLinkMasters(
  threads: readonly Thread[],
  groups: ThreadLinkGroups,
  activity: Readonly<Record<string, number>>,
): { masters: Thread[]; rest: Thread[] } {
  const masters: Thread[] = [];
  const rest: Thread[] = [];
  for (const thread of threads) {
    const group = groups[thread.id];
    if (group && group.slaves.length > 0 && !group.cross_workspace) masters.push(thread);
    else rest.push(thread);
  }
  const score = (thread: Thread) => activity[thread.id] ?? thread.updatedAt;
  masters.sort((a, b) => score(b) - score(a));
  return { masters, rest };
}

export type SidebarProjectEntry<W> =
  | { kind: "project"; workspace: W }
  | { kind: "link"; link: CrossLinkGroup };

/** 项目列表里插入跨项目主从组行：置顶项目之后、普通项目之前。 */
export function orderLinkGroupsAmongProjects<W extends { is_pinned: boolean }>(
  workspaces: readonly W[],
  crossGroups: readonly CrossLinkGroup[],
): SidebarProjectEntry<W>[] {
  const entries: SidebarProjectEntry<W>[] = workspaces.map((workspace) => ({
    kind: "project",
    workspace,
  }));
  if (crossGroups.length === 0) return entries;
  // 项目顺序由用户拖动决定，这里不重排，只在第一个普通项目前插入组行。
  const firstRegular = workspaces.findIndex((workspace) => !workspace.is_pinned);
  const at = firstRegular < 0 ? entries.length : firstRegular;
  const links = crossGroups.map((link): SidebarProjectEntry<W> => ({ kind: "link", link }));
  entries.splice(at, 0, ...links);
  return entries;
}
