import { create } from "zustand";

/** 一次框选几十个包双击时只留最近这些。 */
const MAX_QUEUED = 8;

/**
 * 双击 `.seplugin` 带来的待安装包。审阅框一次只开一个，队首就是正在审阅的那个；
 * 审阅结束（装好 / 取消 / 出错关闭）才出队，下一个接着弹。
 */
interface PluginFileOpenState {
  queue: string[];
  enqueue: (paths: readonly string[]) => void;
  /** 队首审阅结束。 */
  dequeue: () => void;
}

export const usePluginFileOpenStore = create<PluginFileOpenState>((set) => ({
  queue: [],
  enqueue: (paths) =>
    set((state) => {
      const next = [...state.queue];
      for (const path of paths) {
        if (path && !next.includes(path)) next.push(path);
      }
      return { queue: next.slice(Math.max(0, next.length - MAX_QUEUED)) };
    }),
  dequeue: () => set((state) => ({ queue: state.queue.slice(1) })),
}));
