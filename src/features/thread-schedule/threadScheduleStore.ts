/**
 * 对话定时的前端状态：每个对话名下的定时项（输入框上方的定时行读取）、排队等投的运行是否
 * 「延迟执行」，以及每个对话里正在跑的定时轮（运行中行、停止按钮、无人值守提示读取）。
 * 定时项列表经 `loadThreadSchedules` / `cancelThreadSchedule` 读写，命令走 `platform/threadSchedule`。
 */
import { create } from "zustand";
import type { ThreadScheduleDto } from "../../generated/commands";
import { logger } from "../../platform/log";
import { cancelSchedule, listSchedules } from "../../platform/threadSchedule";

/** 一个对话里正在跑的定时轮。 */
export interface ActiveScheduledRun {
  runId: string;
  scheduleId: string;
  title: string;
  /** 错过后补跑（宿主 `delayed`）。 */
  delayed: boolean;
  /** 本轮的流；停止 / 超时中止按它。 */
  streamId: string;
  startedAt: number;
}

interface ThreadScheduleState {
  byThread: Record<string, ThreadScheduleDto[]>;
  /** 已到点、还在排队等投的运行：schedule id → 是否延迟执行。 */
  queuedBySchedule: Record<string, boolean>;
  activeRunByThread: Record<string, ActiveScheduledRun>;
  setSchedules: (threadId: string, schedules: ThreadScheduleDto[]) => void;
  removeSchedule: (threadId: string, scheduleId: string) => void;
  setQueued: (scheduleId: string, delayed: boolean | null) => void;
  setActiveRun: (threadId: string, run: ActiveScheduledRun | null) => void;
  reset: () => void;
}

export const EMPTY_SCHEDULES: ThreadScheduleDto[] = [];

const INITIAL = { byThread: {}, queuedBySchedule: {}, activeRunByThread: {} };

function without<T>(map: Record<string, T>, key: string): Record<string, T> {
  if (!(key in map)) return map;
  const next = { ...map };
  delete next[key];
  return next;
}

export const useThreadScheduleStore = create<ThreadScheduleState>((set) => ({
  ...INITIAL,
  setSchedules: (threadId, schedules) =>
    set((s) => ({ byThread: { ...s.byThread, [threadId]: schedules } })),
  removeSchedule: (threadId, scheduleId) =>
    set((s) => {
      const list = s.byThread[threadId];
      if (!list) return s;
      return {
        byThread: { ...s.byThread, [threadId]: list.filter((item) => item.id !== scheduleId) },
      };
    }),
  setQueued: (scheduleId, delayed) =>
    set((s) => ({
      queuedBySchedule:
        delayed === null
          ? without(s.queuedBySchedule, scheduleId)
          : { ...s.queuedBySchedule, [scheduleId]: delayed },
    })),
  setActiveRun: (threadId, run) =>
    set((s) => ({
      activeRunByThread: run
        ? { ...s.activeRunByThread, [threadId]: run }
        : without(s.activeRunByThread, threadId),
    })),
  reset: () => set(INITIAL),
}));

/** 拉一个对话名下的定时项（只要生效中 / 已暂停的，不含已取消）。失败时保留旧列表。 */
export async function loadThreadSchedules(threadId: string): Promise<ThreadScheduleDto[] | null> {
  try {
    const result = await listSchedules(threadId, false);
    const list = Array.isArray(result) ? result : [];
    useThreadScheduleStore.getState().setSchedules(threadId, list);
    return list;
  } catch (error) {
    logger.warn(`[schedule] 拉取定时项失败 thread=${threadId}:`, error);
    return null;
  }
}

/** 取消一个定时项；成功后立即从本地列表移除（宿主随后也会发 `thread_schedule_changed`）。 */
export async function cancelThreadSchedule(threadId: string, scheduleId: string): Promise<void> {
  await cancelSchedule(scheduleId);
  useThreadScheduleStore.getState().removeSchedule(threadId, scheduleId);
}
