/**
 * 会话历史的"按最后修改时间分组"纯函数（无 React / store 依赖，可单测）。
 *
 * 用于对话标签栏的历史弹层：把（已按项目过滤的）会话按 `updatedAt` 分到
 * 最近 / 2小时 / 10小时 / 昨天 / 之前 五个分组。分组内按 `updatedAt` 倒序，
 * 仅返回非空分组并保持固定展示顺序。
 *
 * 阈值与日历边界集中在本模块（单一来源），不在 UI 层散落魔法值。
 */
import type { Thread } from "../../entities/chat/types";
import { tChat } from "../../i18n/t";

/** "最近"上界：距今不足 2 小时。 */
export const THREAD_GROUP_RECENT_MS = 2 * 60 * 60 * 1000;
/** "2小时"上界：距今不足 10 小时（>=2 小时落入本组）。 */
export const THREAD_GROUP_WITHIN_MS = 10 * 60 * 60 * 1000;

/** 分组 id（稳定枚举，供样式 / 测试引用）。 */
export const THREAD_TIME_GROUP = {
  RECENT: "recent",
  WITHIN_2H: "within2h",
  WITHIN_10H: "within10h",
  YESTERDAY: "yesterday",
  EARLIER: "earlier",
} as const;

export type ThreadTimeGroupId = (typeof THREAD_TIME_GROUP)[keyof typeof THREAD_TIME_GROUP];

/** 分组展示文案。 */
export const THREAD_TIME_GROUP_LABEL_KEY: Record<ThreadTimeGroupId, string> = {
  recent: "history.group.recent",
  within2h: "history.group.within2h",
  within10h: "history.group.within10h",
  yesterday: "history.group.yesterday",
  earlier: "history.group.earlier",
};

/** 固定展示顺序：由近及远。 */
const GROUP_ORDER: readonly ThreadTimeGroupId[] = [
  THREAD_TIME_GROUP.RECENT,
  THREAD_TIME_GROUP.WITHIN_2H,
  THREAD_TIME_GROUP.WITHIN_10H,
  THREAD_TIME_GROUP.YESTERDAY,
  THREAD_TIME_GROUP.EARLIER,
];

/** 一天的毫秒数（仅用于日历日序号换算）。 */
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/** 把时间戳折算为"本地日历日序号"（按本地零点对齐），用于判定今天/昨天。 */
function localDayIndex(ts: number): number {
  const d = new Date(ts);
  const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.floor(midnight / ONE_DAY_MS);
}

/**
 * 判定单个会话所属分组：
 * - 距今 < 2h → 最近；
 * - 距今 < 10h → 2小时；
 * - 否则按日历日：今天 → 10小时；昨天 → 昨天；更早 → 之前。
 *
 * 先按相对时长归类近段、再按日历归类远段，兼顾"刚刚 / 几小时前"的直觉与
 * "昨天 / 之前"的日历语义。
 */
export function groupIdForUpdatedAt(updatedAt: number, now: number): ThreadTimeGroupId {
  const elapsed = now - updatedAt;
  if (elapsed < THREAD_GROUP_RECENT_MS) return THREAD_TIME_GROUP.RECENT;
  if (elapsed < THREAD_GROUP_WITHIN_MS) return THREAD_TIME_GROUP.WITHIN_2H;
  const dayDiff = localDayIndex(now) - localDayIndex(updatedAt);
  if (dayDiff <= 0) return THREAD_TIME_GROUP.WITHIN_10H;
  if (dayDiff === 1) return THREAD_TIME_GROUP.YESTERDAY;
  return THREAD_TIME_GROUP.EARLIER;
}

/**
 * 按项目过滤会话：`workspaceUuid` 相等即同项目；`null`/`undefined` 统一视为
 * 全局对话彼此相等。用于历史弹层只展示与当前激活会话同项目的会话。
 */
export function filterThreadsByProject(
  threads: Thread[],
  workspaceUuid: string | null | undefined,
): Thread[] {
  const target = workspaceUuid ?? null;
  return threads.filter((t) => (t.workspaceUuid ?? null) === target);
}

/** 已分组的结果项：分组 id、展示文案、组内会话（按 updatedAt 倒序）。 */
export interface ThreadTimeGroup {
  id: ThreadTimeGroupId;
  label: string;
  threads: Thread[];
}

/**
 * 把会话按最后修改时间分组：返回非空分组，固定由近及远排序，组内倒序。
 * `now` 由调用方注入（便于测试与一致性）。
 */
export function groupThreadsByTime(threads: Thread[], now: number): ThreadTimeGroup[] {
  const buckets = new Map<ThreadTimeGroupId, Thread[]>();
  for (const thread of threads) {
    const id = groupIdForUpdatedAt(thread.updatedAt, now);
    const list = buckets.get(id);
    if (list) list.push(thread);
    else buckets.set(id, [thread]);
  }
  const result: ThreadTimeGroup[] = [];
  for (const id of GROUP_ORDER) {
    const list = buckets.get(id);
    if (!list || list.length === 0) continue;
    list.sort((a, b) => b.updatedAt - a.updatedAt);
    result.push({ id, label: tChat(THREAD_TIME_GROUP_LABEL_KEY[id]), threads: list });
  }
  return result;
}
