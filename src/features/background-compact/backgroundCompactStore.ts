/**
 * 每个对话在途的后台压缩任务（`compact_background_started` 写入，换入或丢弃时清掉）。
 *
 * 只在内存里：应用重载即丢弃，之后到达的结果因找不到暂存而作废，摘要白做一次（设计 §5.1 的有意取舍）。
 * 输入框上方的后台整理提示条也读这里。
 */
import { create } from "zustand";

export interface PendingCompaction {
  compactionId: string;
  coversThroughSeqNo: number;
  /** 切点之前 segment 的指纹；换入时不一致说明前缀已变，结果作废。 */
  prefixFingerprint: string;
  tokensBefore: number;
  contextWindow: number;
}

interface BackgroundCompactState {
  byThread: Record<string, PendingCompaction>;
  start: (threadId: string, pending: PendingCompaction) => void;
  /** 清掉对话的暂存；给了 compactionId 时只在匹配时清，避免旧任务的迟到事件清掉新任务。 */
  clear: (threadId: string, compactionId?: string) => void;
}

export const useBackgroundCompactStore = create<BackgroundCompactState>((set) => ({
  byThread: {},
  start: (threadId, pending) => set((s) => ({ byThread: { ...s.byThread, [threadId]: pending } })),
  clear: (threadId, compactionId) =>
    set((s) => {
      const current = s.byThread[threadId];
      if (!current || (compactionId && current.compactionId !== compactionId)) return s;
      const byThread = { ...s.byThread };
      delete byThread[threadId];
      return { byThread };
    }),
}));
