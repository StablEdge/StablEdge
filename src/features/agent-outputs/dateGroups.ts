import type { AgentOutputRow } from "../../generated/commands";

export type ArtifactDateGroupKey = "today" | "threeDays" | "thisWeek" | "thisMonth" | "earlier";

/** 展示顺序，也是宿主 `group_counts` 的下标顺序。 */
export const ARTIFACT_DATE_GROUP_ORDER: readonly ArtifactDateGroupKey[] = [
  "today",
  "threeDays",
  "thisWeek",
  "thisMonth",
  "earlier",
];

const MS_PER_SECOND = 1000;

export interface ArtifactDateGroup {
  key: ArtifactDateGroupKey;
  items: AgentOutputRow[];
  /** 标题上的数字：有宿主分组计数时用真实总数，否则是已加载条数。 */
  count: number;
}

function startOfLocalDay(value: Date): Date {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate());
}

function startOfLocalWeek(value: Date): Date {
  const day = startOfLocalDay(value);
  const daysSinceMonday = (day.getDay() + 6) % 7;
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() - daysSinceMonday);
}

/**
 * 前四组的下界（秒），按非递增排列，供宿主按同一口径分组计数。
 * 本周 / 本月的起点可能晚于「近三天」边界，此时 {@link artifactDateGroupKey} 先命中前一组，
 * 这里取累计最小值，让被前一组吃掉的那组计数为 0，与前端分组完全一致。
 */
export function artifactDateGroupBoundaries(now = new Date()): number[] {
  const today = startOfLocalDay(now);
  const starts = [
    today,
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - 3),
    startOfLocalWeek(now),
    new Date(now.getFullYear(), now.getMonth(), 1),
  ];
  let floor = Number.POSITIVE_INFINITY;
  return starts.map((start) => {
    floor = Math.min(floor, Math.floor(start.getTime() / MS_PER_SECOND));
    return floor;
  });
}

export function artifactDateGroupKey(
  createdAtSeconds: number,
  now = new Date(),
): ArtifactDateGroupKey {
  const createdAt = new Date(createdAtSeconds * MS_PER_SECOND);
  const today = startOfLocalDay(now);
  const createdDay = startOfLocalDay(createdAt);
  if (createdDay >= today) return "today";
  const threeDayBoundary = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 3);
  if (createdDay >= threeDayBoundary) return "threeDays";
  if (createdDay >= startOfLocalWeek(now)) return "thisWeek";
  const month = new Date(now.getFullYear(), now.getMonth(), 1);
  if (createdDay >= month) return "thisMonth";
  return "earlier";
}

/**
 * `groupCounts` 与 {@link ARTIFACT_DATE_GROUP_ORDER} 一一对应（宿主按
 * {@link artifactDateGroupBoundaries} 算出）；不传时标题数字取已加载条数。
 */
export function groupArtifactsByDate(
  items: AgentOutputRow[],
  now = new Date(),
  groupCounts?: readonly number[] | null,
): ArtifactDateGroup[] {
  const grouped = new Map<ArtifactDateGroupKey, AgentOutputRow[]>();
  for (const item of items) {
    const key = artifactDateGroupKey(item.created_at, now);
    grouped.set(key, [...(grouped.get(key) ?? []), item]);
  }
  return ARTIFACT_DATE_GROUP_ORDER.flatMap((key, index) => {
    const groupItems = grouped.get(key);
    if (!groupItems?.length) return [];
    // 新产物刚到、计数还没跟上时也不能少于眼前看得到的条数。
    const count = Math.max(groupCounts?.[index] ?? 0, groupItems.length);
    return [{ key, items: groupItems, count }];
  });
}
