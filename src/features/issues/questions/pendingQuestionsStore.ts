/**
 * 跨对话待答问题（Q175 ②「全局待答」）的前端缓存：待办页「等你回答」组与标题栏角标共用。
 *
 * 真相在宿主问题表；问题表有变化宿主广播 `THREAD_QUESTION_CHANGED`，由 `useIssueHostEvents`
 * 重读（不另设事件）。账号作用域代号变了，迟到的结果直接丢弃；登出时由 `resetUserStores` 重置。
 */
import { create } from "zustand";
import type { ThreadQuestionPendingItem } from "../../../generated/commands";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../../../platform/accountScope";
import { logger } from "../../../platform/log";
import { listPendingQuestions } from "../../chat/master-slave/question/questionApi";

interface PendingQuestionsState {
  items: ThreadQuestionPendingItem[];
  loaded: boolean;
  loadError: unknown;
  refresh: () => Promise<void>;
}

const INITIAL = {
  items: [] as ThreadQuestionPendingItem[],
  loaded: false,
  loadError: null as unknown,
};

export const usePendingQuestionsStore = create<PendingQuestionsState>()((set) => ({
  ...INITIAL,
  refresh: async () => {
    const generation = currentAccountScopeGeneration();
    try {
      const result = await listPendingQuestions();
      if (!isCurrentAccountScopeGeneration(generation)) return;
      set({ items: result.items, loaded: true, loadError: null });
    } catch (error) {
      if (!isCurrentAccountScopeGeneration(generation)) return;
      logger.warn("[issues] pending questions refresh failed", error);
      set({ loadError: error });
    }
  },
}));
