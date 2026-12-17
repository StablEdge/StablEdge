/**
 * 设置 › 项目：列表的分组、筛选、排序与日期格式（纯函数，组件只管渲染）。
 *
 * - 已归档的置顶成一节，按归档时间倒序；使用中的按最近使用倒序。
 * - 搜索同时匹配名称和路径，不分大小写。
 * - 对话数按 `thread.workspaceUuid` 归到项目上，含已归档的对话。
 */
import type { Thread } from "../../../../entities/chat/coreTypes";
import { isWorkspaceArchived } from "../../../../entities/workspace/visibleWorkspaces";
import type { WorkspaceInfo } from "../../../../generated/commands";

export const PROJECT_FILTERS = ["all", "active", "archived"] as const;
export type ProjectFilter = (typeof PROJECT_FILTERS)[number];

/** 列表行需要的项目字段；`archived_at` 由数据层（A）补进 `WorkspaceInfo`。 */
export type ProjectEntry = Pick<
  WorkspaceInfo,
  "uuid" | "name" | "path" | "kind" | "last_opened_at" | "archived_at"
>;

/** store 里还没有工作区状态时的稳定空列表（选择器不能每次返回新数组）。 */
export const NO_PROJECTS: readonly WorkspaceInfo[] = [];

export interface ProjectRowModel {
  project: ProjectEntry;
  threadCount: number;
}

export interface ProjectListModel {
  archived: ProjectRowModel[];
  active: ProjectRowModel[];
  /** 不受搜索影响的总数，分段按钮上显示。 */
  counts: Record<ProjectFilter, number>;
}

/** 归档判定与全站同口径，直接用数据层的 `isWorkspaceArchived`。 */
export const isProjectArchived = isWorkspaceArchived;

export function countThreadsByWorkspace(threads: readonly Thread[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const thread of threads) {
    if (!thread.workspaceUuid) continue;
    counts.set(thread.workspaceUuid, (counts.get(thread.workspaceUuid) ?? 0) + 1);
  }
  return counts;
}

function matchesQuery(project: ProjectEntry, needle: string): boolean {
  if (!needle) return true;
  return (
    project.name.toLocaleLowerCase().includes(needle) ||
    project.path.toLocaleLowerCase().includes(needle)
  );
}

function timeOf(value: string | null | undefined): number {
  if (!value) return 0;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? 0 : ms;
}

export function buildProjectList(
  projects: readonly ProjectEntry[],
  threads: readonly Thread[],
  filter: ProjectFilter,
  query: string,
): ProjectListModel {
  const threadCounts = countThreadsByWorkspace(threads);
  const toRow = (project: ProjectEntry): ProjectRowModel => ({
    project,
    threadCount: threadCounts.get(project.uuid) ?? 0,
  });
  const archivedAll = projects.filter(isProjectArchived);
  const activeAll = projects.filter((project) => !isProjectArchived(project));
  const needle = query.trim().toLocaleLowerCase();

  const archived =
    filter === "active"
      ? []
      : archivedAll
          .filter((project) => matchesQuery(project, needle))
          .sort((a, b) => timeOf(b.archived_at) - timeOf(a.archived_at))
          .map(toRow);
  const active =
    filter === "archived"
      ? []
      : activeAll
          .filter((project) => matchesQuery(project, needle))
          .sort((a, b) => timeOf(b.last_opened_at) - timeOf(a.last_opened_at))
          .map(toRow);

  return {
    archived,
    active,
    counts: { all: projects.length, active: activeAll.length, archived: archivedAll.length },
  };
}

/** 设置页里的短日期：今年写 `MM-DD`，往年写 `YYYY-MM-DD`；解析不了的原样返回空串。 */
export function formatShortDate(
  value: string | number | null | undefined,
  now = new Date(),
): string {
  if (value === null || value === undefined || value === "") return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return date.getFullYear() === now.getFullYear()
    ? `${month}-${day}`
    : `${date.getFullYear()}-${month}-${day}`;
}
