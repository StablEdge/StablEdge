import { useEffect, useSyncExternalStore } from "react";
import { logger } from "../../../platform/log";
import { useChatStore } from "../../../stores/chatStore";
import {
  fetchUsageDayModels,
  fetchUsageDays,
  fetchUsageRetentionDays,
  type MeUsageGroup,
} from "./meUsageApi";
import { ME_USAGE_YEAR_DAYS, daysAgo, localDayKey } from "./meUsageDays";
import { ME_USAGE_PURPOSE_MEMORY, usageModelsByDay, type MeUsageModel } from "./meUsageModels";

export type MeUsageStatus = "idle" | "loading" | "ready" | "failed";

export interface MeUsageSnapshot {
  status: MeUsageStatus;
  /** 按本地日期 `YYYY-MM-DD` 存的分组；没有的日子按 0。 */
  groups: ReadonlyMap<string, MeUsageGroup>;
  /** 同一天按模型分的用量（排好序）；按模型取数失败时为空，不影响金额和热力图。近一年按模型累计也从这里算。 */
  models: ReadonlyMap<string, MeUsageModel[]>;
  retentionDays: number | null;
  /** 取数时的「今天」；过了 0 点再刷新时整年重取。 */
  todayKey: string;
}

/** 一轮对话结束后等一会儿再取：MH 在流结束后才落用量记录。 */
const TURN_END_REFRESH_DELAY_MS = 1500;

let snapshot: MeUsageSnapshot = {
  status: "idle",
  groups: new Map(),
  models: new Map(),
  retentionDays: null,
  todayKey: "",
};

/**
 * 按模型只是补充信息：取失败记一条日志，返回 null，不让整张卡变成取数失败。
 * 记忆整理那一份另取（单列一行）；它取失败就不单列，花费留在模型行里。
 */
async function fetchModelsOrNull(from: Date): Promise<Map<string, MeUsageModel[]> | null> {
  try {
    const [all, memory] = await Promise.all([
      fetchUsageDayModels(from),
      fetchUsageDayModels(from, ME_USAGE_PURPOSE_MEMORY).catch((reason: unknown) => {
        logger.warn("[me-usage] load memory maintenance usage failed", { error: reason });
        return [];
      }),
    ]);
    return usageModelsByDay(all, memory);
  } catch (reason) {
    logger.warn("[me-usage] load models failed", { error: reason });
    return null;
  }
}
const listeners = new Set<() => void>();

function publish(next: Partial<MeUsageSnapshot>) {
  snapshot = { ...snapshot, ...next };
  listeners.forEach((listener) => listener());
}

function byDay(groups: MeUsageGroup[]): Map<string, MeUsageGroup> {
  const map = new Map<string, MeUsageGroup>();
  for (const group of groups) if (group.key.day) map.set(group.key.day, group);
  return map;
}

/** 进页面时取一次整年（从 364 天前的本地 0 点起）。 */
export async function loadMeUsageYear(): Promise<void> {
  if (snapshot.status === "loading") return;
  const today = new Date();
  publish({ status: "loading" });
  try {
    const from = daysAgo(today, ME_USAGE_YEAR_DAYS - 1);
    const [groups, models, retentionDays] = await Promise.all([
      fetchUsageDays(from),
      fetchModelsOrNull(from),
      fetchUsageRetentionDays().catch(() => null),
    ]);
    publish({
      status: "ready",
      groups: byDay(groups),
      models: models ?? new Map(),
      retentionDays,
      todayKey: localDayKey(today),
    });
  } catch (reason) {
    logger.warn("[me-usage] load year failed", { error: reason });
    publish({ status: snapshot.groups.size > 0 ? "ready" : "failed" });
  }
}

/** 每轮结束只重取今天，并进缓存；已经跨过 0 点就整年重取。 */
export async function refreshMeUsageToday(): Promise<void> {
  const today = new Date();
  const key = localDayKey(today);
  if (snapshot.status !== "ready" || snapshot.todayKey !== key) {
    await loadMeUsageYear();
    return;
  }
  try {
    const [days, todayModels] = await Promise.all([
      fetchUsageDays(daysAgo(today, 0)),
      fetchModelsOrNull(daysAgo(today, 0)),
    ]);
    const group = byDay(days).get(key);
    const groups = new Map(snapshot.groups);
    if (group) groups.set(key, group);
    else groups.delete(key);
    const models = new Map(snapshot.models);
    const list = todayModels?.get(key);
    if (list) models.set(key, list);
    else if (todayModels) models.delete(key);
    publish({ groups, models });
  } catch (reason) {
    logger.warn("[me-usage] refresh today failed", { error: reason });
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** 用量缓存（Me 侧栏卡片和全年弹层共用）。首次挂载时取整年，之后任一对话的流结束就刷新今天。 */
export function useMeUsageYear(): MeUsageSnapshot {
  const state = useSyncExternalStore(subscribe, () => snapshot);
  useEffect(() => {
    if (snapshot.status === "idle") void loadMeUsageYear();
    let timer: number | undefined;
    const unsubscribe = useChatStore.subscribe((next, prev) => {
      const ended =
        Object.keys(next.streamingByThread).length < Object.keys(prev.streamingByThread).length;
      if (!ended) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void refreshMeUsageToday(), TURN_END_REFRESH_DELAY_MS);
    });
    // 窗口回到前台时也补一次今天（过了 0 点会整年重取），免得长时间不对话时「今天」停在昨天。
    const onFocus = () => void refreshMeUsageToday();
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
      unsubscribe();
    };
  }, []);
  return state;
}
