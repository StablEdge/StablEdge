/**
 * 每个对话里还在后台跑的子代理（由轮询器按 sidecar 快照写入），供输入框上方的等待提示条读取。
 */
import { create } from "zustand";
import type { BackgroundWorkerSummary } from "./backgroundWorkerSummary";
import { noteWokenSleeps, type WokenSleeps } from "./sleepWokenTracker";

export type { BackgroundWorkerSummary } from "./backgroundWorkerSummary";

export interface BackgroundThreadState {
  running: BackgroundWorkerSummary[];
  undelivered: number;
}

interface BackgroundSubagentState {
  byThread: Record<string, BackgroundThreadState>;
  /** 轮询器写过快照的对话；clearThread 后仍保留，用来区分「首轮轮询前」与「轮询已结束」。 */
  polled: Record<string, true>;
  /** 本会话内过了唤醒时刻才从名单里消失的 sleep（见 `sleepWokenTracker`）。 */
  woken: WokenSleeps;
  setThread: (threadId: string, next: BackgroundThreadState) => void;
  clearThread: (threadId: string) => void;
}

export const EMPTY_BACKGROUND_THREAD: BackgroundThreadState = { running: [], undelivered: 0 };

export const useBackgroundSubagentStore = create<BackgroundSubagentState>((set) => ({
  byThread: {},
  polled: {},
  woken: {},
  setThread: (threadId, next) =>
    set((s) => ({
      byThread: { ...s.byThread, [threadId]: next },
      polled: s.polled[threadId] ? s.polled : { ...s.polled, [threadId]: true },
      woken: noteWokenSleeps(s.woken, threadId, s.byThread[threadId]?.running, next.running),
    })),
  clearThread: (threadId) =>
    set((s) => {
      if (!(threadId in s.byThread)) return s;
      const byThread = { ...s.byThread };
      delete byThread[threadId];
      return {
        byThread,
        woken: noteWokenSleeps(s.woken, threadId, s.byThread[threadId].running, []),
      };
    }),
}));
