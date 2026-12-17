import type { Thread } from "../../entities/chat/types";
import type { ThreadSearchHit, WorkspaceInfo } from "../../generated/commands";
import { tWorkspace } from "../../i18n/t";
import { resolveThreadDisplayTitle } from "../../stores/chatActions/threadTitle";
import { isWorkspaceArchived } from "../../entities/workspace/visibleWorkspaces";
import {
  ALL_PROJECTS_FILTER_KEY,
  GLOBAL_GROUP_KEY,
  RECENT_PROJECTS_MAX,
  SEARCH_DAY_MS,
  SEARCH_MONTH_DAYS,
  SEARCH_TIME_FILTER,
  SEARCH_WEEK_DAYS,
  type SearchTimeFilter,
} from "./constants";

export interface GroupedSearchItem {
  threadId: string;
  segmentId?: string | null;
  title: string;
  updatedAt: number;
  snippet?: string | null;
  /** 对话自己或所属项目已归档：结果行标「已归档」（侧栏里看不到，搜索里照样能搜到、能打开）。 */
  archived?: boolean;
}

export interface ConversationSearchFilters {
  projectKey: string;
  timeFilter: SearchTimeFilter;
}

export interface GroupedSearchProject {
  key: string;
  name: string;
  items: GroupedSearchItem[];
}

interface ProjectBucket {
  key: string;
  name: string;
  orderAt: number;
  items: GroupedSearchItem[];
}

function toMillis(value: string): number {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function byUpdatedAtDesc<T extends { updatedAt: number }>(a: T, b: T): number {
  return b.updatedAt - a.updatedAt;
}

function archivedWorkspaceSet(workspaces: WorkspaceInfo[]): Set<string> {
  return new Set(workspaces.filter(isWorkspaceArchived).map((ws) => ws.uuid));
}

function isArchivedHit(
  archivedAt: number | null | undefined,
  workspaceUuid: string | null | undefined,
  archivedWorkspaces: Set<string>,
): boolean {
  return archivedAt != null || (workspaceUuid != null && archivedWorkspaces.has(workspaceUuid));
}

function workspaceLabelMap(workspaces: WorkspaceInfo[]): Map<string, string> {
  const labels = new Map<string, string>();
  for (const ws of workspaces) {
    labels.set(ws.uuid, ws.name);
  }
  return labels;
}

function matchesProject(workspaceUuid: string | null | undefined, projectKey: string): boolean {
  if (projectKey === ALL_PROJECTS_FILTER_KEY) return true;
  if (projectKey === GLOBAL_GROUP_KEY) return !workspaceUuid;
  return workspaceUuid === projectKey;
}

function startOfToday(now: number): number {
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function matchesTime(updatedAt: number, timeFilter: SearchTimeFilter, now: number): boolean {
  if (timeFilter === SEARCH_TIME_FILTER.ALL) return true;
  if (timeFilter === SEARCH_TIME_FILTER.TODAY) return updatedAt >= startOfToday(now);
  if (timeFilter === SEARCH_TIME_FILTER.WEEK) {
    return updatedAt >= now - SEARCH_WEEK_DAYS * SEARCH_DAY_MS;
  }
  return updatedAt >= now - SEARCH_MONTH_DAYS * SEARCH_DAY_MS;
}

export function groupDefaultThreads(
  threads: Thread[],
  workspaces: WorkspaceInfo[],
  filters: ConversationSearchFilters,
  now: number = Date.now(),
): GroupedSearchProject[] {
  const workspaceByUuid = new Map(workspaces.map((ws) => [ws.uuid, ws]));
  const archivedWorkspaces = archivedWorkspaceSet(workspaces);
  const buckets = new Map<string, ProjectBucket>();

  const filteredThreads = threads.filter(
    (thread) =>
      matchesProject(thread.workspaceUuid, filters.projectKey) &&
      matchesTime(thread.updatedAt, filters.timeFilter, now),
  );

  for (const thread of filteredThreads) {
    const key = thread.workspaceUuid ?? GLOBAL_GROUP_KEY;
    const workspace = thread.workspaceUuid ? workspaceByUuid.get(thread.workspaceUuid) : undefined;
    const name = workspace?.name ?? tWorkspace("search.globalGroup");
    const orderAt = workspace ? toMillis(workspace.last_opened_at) : thread.updatedAt;
    const bucket = buckets.get(key) ?? { key, name, orderAt, items: [] };
    bucket.items.push({
      threadId: thread.id,
      title: resolveThreadDisplayTitle(thread.title),
      updatedAt: thread.updatedAt,
      snippet: null,
      archived: isArchivedHit(thread.archivedAt, thread.workspaceUuid, archivedWorkspaces),
    });
    bucket.orderAt = Math.max(bucket.orderAt, orderAt, thread.updatedAt);
    buckets.set(key, bucket);
  }

  return [...buckets.values()]
    .sort((a, b) => b.orderAt - a.orderAt)
    .slice(0, filters.projectKey === ALL_PROJECTS_FILTER_KEY ? RECENT_PROJECTS_MAX : undefined)
    .map((bucket) => ({
      key: bucket.key,
      name: bucket.name,
      items: bucket.items.sort(byUpdatedAtDesc),
    }))
    .filter((bucket) => bucket.items.length > 0);
}

export function groupSearchedThreads(
  hits: ThreadSearchHit[],
  workspaces: WorkspaceInfo[],
  filters: ConversationSearchFilters,
  now: number = Date.now(),
): GroupedSearchProject[] {
  const labels = workspaceLabelMap(workspaces);
  const archivedWorkspaces = archivedWorkspaceSet(workspaces);
  const buckets = new Map<string, ProjectBucket>();

  const filteredHits = hits.filter(
    (hit) =>
      matchesProject(hit.workspace_uuid, filters.projectKey) &&
      matchesTime(hit.updated_at, filters.timeFilter, now),
  );

  for (const hit of filteredHits) {
    const key = hit.workspace_uuid ?? GLOBAL_GROUP_KEY;
    const name =
      key === GLOBAL_GROUP_KEY
        ? tWorkspace("search.globalGroup")
        : (labels.get(key) ?? tWorkspace("search.unknownProject"));
    const bucket = buckets.get(key) ?? { key, name, orderAt: hit.updated_at, items: [] };
    bucket.items.push({
      threadId: hit.id,
      segmentId: hit.segment_id,
      title: resolveThreadDisplayTitle(hit.title),
      updatedAt: hit.updated_at,
      snippet: hit.snippet,
      archived: isArchivedHit(hit.archived_at, hit.workspace_uuid, archivedWorkspaces),
    });
    bucket.orderAt = Math.max(bucket.orderAt, hit.updated_at);
    buckets.set(key, bucket);
  }

  return [...buckets.values()]
    .sort((a, b) => b.orderAt - a.orderAt)
    .map((bucket) => ({
      key: bucket.key,
      name: bucket.name,
      items: bucket.items.sort(byUpdatedAtDesc),
    }));
}
