import { create } from "zustand";

/**
 * 「在任务中心打开这个任务」的跨页请求。
 *
 * 对话页任务档的草稿卡片发起：`AppLayout` 看见请求就切到任务页，任务页挂上后
 * 自己取走并打开画布。切页时不清请求——任务页此刻往往还没挂载，清早了请求就丢了。
 */
interface TaskOpenRequestState {
  /** 待打开的任务 ID；`null` 表示没有在途请求。 */
  taskId: string | null;
  /** 画布会话已由发起方备好（未保存的草稿），任务页只需切过去，不再从存储加载。 */
  preloaded: boolean;
  requestOpen: (taskId: string, preloaded?: boolean) => void;
  clearRequest: () => void;
}

export const useTaskOpenRequestStore = create<TaskOpenRequestState>((set) => ({
  taskId: null,
  preloaded: false,
  requestOpen: (taskId, preloaded = false) => {
    if (taskId) set({ taskId, preloaded });
  },
  clearRequest: () => set({ taskId: null, preloaded: false }),
}));
