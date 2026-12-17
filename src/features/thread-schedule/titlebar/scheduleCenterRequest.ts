/**
 * 「查看全部定时」的跨页请求（消息中心「定时」页签发起）：跳到侧栏「自动化节点」的「对话定时」子页。
 *
 * 同其他跨页请求只负责投递：`useCrossPageRequestNavigation` 看见序号变了就切到任务中心，
 * 任务中心挂上后自己取走、切到「对话定时」子页（它此刻可能还没挂载，所以切页时不清）。
 * 任务画布开着时任务中心先不取，等用户关掉画布回到列表再取；`pending` 只有一个，连发合并。
 */
import { create } from "zustand";

interface ScheduleCenterRequestState {
  /** 递增序号：同一请求连发也能触发。 */
  seq: number;
  /** 还没被任务中心取走。 */
  pending: boolean;
  request: () => void;
  /** 任务中心侧：有待处理的请求就取走并返回 true。 */
  take: () => boolean;
}

export const useScheduleCenterRequestStore = create<ScheduleCenterRequestState>((set, get) => ({
  seq: 0,
  pending: false,
  request: () => set((s) => ({ seq: s.seq + 1, pending: true })),
  take: () => {
    if (!get().pending) return false;
    set({ pending: false });
    return true;
  },
}));

export function requestScheduleCenter(): void {
  useScheduleCenterRequestStore.getState().request();
}
