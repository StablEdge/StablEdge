/**
 * 负责人面板「Agent · 已有对话」的分组：按工作区分组，当前工作区排第一并默认展开，其余按最近活动
 * 排、默认收起，不属于任何已登记工作区的对话归到最后一组；每组先列最近几条，其余点「其余 N 条」看全。
 * 搜索时只留标题匹配的对话，匹配到的组全部展开、列全。纯函数，文字由组件给。
 */
import { resolveThreadDisplayTitle } from "../../../stores/chatActions/threadTitle";
import type { PanelWorkspace } from "./assigneePanelLogic";
import { PANEL_NO_WORKSPACE_KEY, PANEL_THREAD_PREVIEW } from "./panelConstants";

export interface PanelThreadSource {
  id: string;
  title: string;
  updatedAt: number;
  workspaceUuid?: string | null;
}

export interface PanelThreadRow {
  id: string;
  /** 已按侧栏口径兜底（空标题显示「新对话」）。 */
  title: string;
  updatedAt: number;
}

export interface ThreadGroup {
  /** 工作区 uuid；不属于任何已登记工作区的那组是 `PANEL_NO_WORKSPACE_KEY`。 */
  key: string;
  /** 工作区名；未归入工作区那组为 null，由组件显示「未归入工作区」。 */
  name: string | null;
  current: boolean;
  /** 按最近活动从新到旧。 */
  rows: PanelThreadRow[];
}

export interface GroupExpansion {
  /** 展开的组。 */
  open: string[];
  /** 列全（不只前几条）的组：选中的对话排在预览之外时，打开就要看得到它。 */
  full: string[];
}

export interface VisibleRows {
  rows: PanelThreadRow[];
  /** 没列出来的条数（「其余 N 条」）。 */
  rest: number;
}

function latest(group: ThreadGroup): number {
  return group.rows[0]?.updatedAt ?? 0;
}

function rank(group: ThreadGroup): number {
  if (group.current) return 0;
  return group.key === PANEL_NO_WORKSPACE_KEY ? 2 : 1;
}

export function groupThreads(
  threads: readonly PanelThreadSource[],
  workspaces: readonly PanelWorkspace[],
  current: string | null,
  exclude: readonly string[] = [],
): ThreadGroup[] {
  const names = new Map(workspaces.map((workspace) => [workspace.uuid, workspace.name]));
  const groups = new Map<string, ThreadGroup>();
  for (const thread of threads) {
    if (exclude.includes(thread.id)) continue;
    const uuid = thread.workspaceUuid ?? PANEL_NO_WORKSPACE_KEY;
    const key = names.has(uuid) ? uuid : PANEL_NO_WORKSPACE_KEY;
    const group = groups.get(key) ?? {
      key,
      name: names.get(key) ?? null,
      current: key !== PANEL_NO_WORKSPACE_KEY && key === current,
      rows: [],
    };
    group.rows.push({
      id: thread.id,
      title: resolveThreadDisplayTitle(thread.title),
      updatedAt: thread.updatedAt,
    });
    groups.set(key, group);
  }
  const list = [...groups.values()];
  for (const group of list) group.rows.sort((a, b) => b.updatedAt - a.updatedAt);
  return list.sort((a, b) => rank(a) - rank(b) || latest(b) - latest(a));
}

/** 按标题搜（不区分大小写）；没有匹配对话的组不留。 */
export function searchGroups(groups: readonly ThreadGroup[], query: string): ThreadGroup[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...groups];
  return groups
    .map((group) => ({
      ...group,
      rows: group.rows.filter((row) => row.title.toLowerCase().includes(needle)),
    }))
    .filter((group) => group.rows.length > 0);
}

/**
 * 打开时展开哪些组：当前工作区，以及选中对话所在的组；都没有时展开第一组。
 * 选中的对话排在预览条数之外时，它那组列全。
 */
export function initialExpansion(
  groups: readonly ThreadGroup[],
  selectedThreadId: string,
): GroupExpansion {
  const open = new Set<string>();
  const full: string[] = [];
  for (const group of groups) {
    if (group.current) open.add(group.key);
    // 对话 id 不会是空串，没选对话时自然找不到。
    const index = group.rows.findIndex((row) => row.id === selectedThreadId);
    if (index < 0) continue;
    open.add(group.key);
    if (index >= PANEL_THREAD_PREVIEW) full.push(group.key);
  }
  const first = groups[0];
  if (open.size === 0 && first) open.add(first.key);
  return { open: [...open], full };
}

/** 一组里列出哪些对话：搜索中或已列全时全部，否则前几条加「其余 N 条」。 */
export function visibleRows(group: ThreadGroup, full: boolean, searching: boolean): VisibleRows {
  if (full || searching) return { rows: group.rows, rest: 0 };
  return {
    rows: group.rows.slice(0, PANEL_THREAD_PREVIEW),
    rest: Math.max(0, group.rows.length - PANEL_THREAD_PREVIEW),
  };
}
