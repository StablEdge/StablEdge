import { create } from "zustand";

/** 一次框选很多个主题包双击时只留最近这些。 */
const MAX_QUEUED = 8;

/**
 * 待导入的主题包（双击 `.sdt`、拖入窗口、设置页「导入」）。导入框一次只开一个，队首就是
 * 正在审阅的那个；审阅结束（导入完 / 取消 / 出错关闭）才出队，下一个接着弹。
 */
interface ThemeImportQueueState {
  queue: string[];
  enqueue: (paths: readonly string[]) => void;
  /** 队首审阅结束。 */
  dequeue: () => void;
}

export const useThemeImportStore = create<ThemeImportQueueState>((set) => ({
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
