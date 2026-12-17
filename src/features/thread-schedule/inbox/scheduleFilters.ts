/** 定时项列表的筛选（关键词、按对话、去处、状态）与按状态分组，纯函数。 */
import type { ThreadScheduleDto } from "../../../generated/commands";
import { FILTER_ALL } from "./constants";
import { SCHEDULE_GROUPS } from "./listLayout";

export interface ScheduleFilter {
  /** 关键词：匹配定时标题与来源对话标题，空串不过滤。 */
  query: string;
  /** 来源对话 id，或 `FILTER_ALL`。 */
  threadId: string;
  /** `origin_thread` / `new_thread`，或 `FILTER_ALL`。 */
  target: string;
  /** `active` / `paused` / `cancelled`，或 `FILTER_ALL`。 */
  status: string;
}

export const DEFAULT_SCHEDULE_FILTER: ScheduleFilter = {
  query: "",
  threadId: FILTER_ALL,
  target: FILTER_ALL,
  status: FILTER_ALL,
};

/** 关键词按空白拆开，各词都要命中。 */
const QUERY_TOKEN_SPLIT = /\s+/;

function matches(value: string, wanted: string): boolean {
  return wanted === FILTER_ALL || value === wanted;
}

function matchesQuery(haystack: string, query: string): boolean {
  const tokens = query.trim().toLowerCase().split(QUERY_TOKEN_SPLIT).filter(Boolean);
  const text = haystack.toLowerCase();
  return tokens.every((token) => text.includes(token));
}

/** 「筛选」按钮上的数字：生效的结构化筛选项个数（关键词不算）。 */
export function activeFacetCount(filter: ScheduleFilter): number {
  return [filter.threadId, filter.target, filter.status].filter((v) => v !== FILTER_ALL).length;
}

export function isScheduleFilterActive(filter: ScheduleFilter): boolean {
  return activeFacetCount(filter) > 0 || filter.query.trim().length > 0;
}

/** `threadTitleOf` 给出来源对话标题，关键词也匹配它；不给时只匹配定时标题。 */
export function filterSchedules(
  schedules: readonly ThreadScheduleDto[],
  filter: ScheduleFilter,
  threadTitleOf: (threadId: string) => string = () => "",
): ThreadScheduleDto[] {
  return schedules.filter(
    (item) =>
      matches(item.thread_id, filter.threadId) &&
      matches(item.target, filter.target) &&
      matches(item.status, filter.status) &&
      matchesQuery(`${item.title}\n${threadTitleOf(item.thread_id)}`, filter.query),
  );
}

/** 列表里出现过的来源对话（去重，按首次出现的顺序），供「按对话」筛选。 */
export function scheduleThreadIds(schedules: readonly ThreadScheduleDto[]): string[] {
  return [...new Set(schedules.map((item) => item.thread_id))];
}

export interface ScheduleGroup {
  status: string;
  items: ThreadScheduleDto[];
}

/** 按状态分组（生效中 / 已暂停 / 已取消，顺序固定），空组不出。认不出的状态并进最后一组。 */
export function groupSchedules(schedules: readonly ThreadScheduleDto[]): ScheduleGroup[] {
  const last = SCHEDULE_GROUPS[SCHEDULE_GROUPS.length - 1];
  const keyOf = (status: string) => (SCHEDULE_GROUPS.includes(status) ? status : last);
  return SCHEDULE_GROUPS.map((status) => ({
    status,
    items: schedules.filter((item) => keyOf(item.status) === status),
  })).filter((group) => group.items.length > 0);
}
