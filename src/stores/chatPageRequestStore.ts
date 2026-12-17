import { create } from "zustand";

/**
 * 别的一级页面请求回到对话页：在 CI/CD 状态栏弹层里打开本地文件、打开运行详情标签、把失败交给
 * Agent 时，结果都落在对话工作区（编辑区 / 对话），要切过去用户才看得到。
 *
 * 和其他跨页请求一样只负责投递，切页由 `useCrossPageRequestNavigation` 完成；
 * 用递增序号表示一次请求，同一页面连续请求也能触发。
 */
interface ChatPageRequestState {
  seq: number;
  /** 这次请求要不要同时显示编辑区（打开文件 / 标签时要，交给 Agent 时不用）。 */
  showEditor: boolean;
  request: (showEditor: boolean) => void;
}

export const useChatPageRequestStore = create<ChatPageRequestState>((set) => ({
  seq: 0,
  showEditor: false,
  request: (showEditor) => set((s) => ({ seq: s.seq + 1, showEditor })),
}));

export function requestChatPage(showEditor: boolean): void {
  useChatPageRequestStore.getState().request(showEditor);
}
