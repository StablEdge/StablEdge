import { create } from "zustand";
import type { IssueDraft } from "./issueDraft";

/**
 * 「带着草稿去新建任务」的跨页请求。
 *
 * 发起方（选区横条、系统提醒栏）只投递；`useCrossPageRequestNavigation` 看见请求切到任务页，
 * 任务页挂上后自己取走并打开新建对话框。切页时不清请求——任务页此刻可能还没挂载。
 */
interface IssueDraftRequestState {
  draft: IssueDraft | null;
  /** 每次请求自增，同一份草稿连发两次也能被看见。 */
  seq: number;
  request: (draft: IssueDraft) => void;
  clear: () => void;
}

export const useIssueDraftRequestStore = create<IssueDraftRequestState>((set) => ({
  draft: null,
  seq: 0,
  request: (draft) => set((state) => ({ draft, seq: state.seq + 1 })),
  clear: () => set({ draft: null }),
}));
