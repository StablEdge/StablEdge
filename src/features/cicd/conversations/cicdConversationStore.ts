import { useEffect } from "react";
import { create } from "zustand";
import type { CicdConversation } from "../../../generated/commands";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";

/**
 * CI/CD 对话绑定（方案 §13.1）：哪些对话是 CI/CD 对话、各绑哪个仓库。
 *
 * 真源在宿主 `<user_root>/cicd/conversations.json`；对话 / 项目删除时宿主同步清理，
 * 这里只按 id 过滤（侧栏只看仍存在的对话），不必跟着删。
 */
interface CicdConversationState {
  byThread: Record<string, CicdConversation>;
  loaded: boolean;
  load: () => Promise<void>;
  /** 绑定新对话；失败时抛出宿主错误（`CICD_*`），由调用方回滚。 */
  bind: (threadId: string, repoRoot: string) => Promise<CicdConversation>;
}

export const useCicdConversationStore = create<CicdConversationState>((set) => ({
  byThread: {},
  loaded: false,
  load: async () => {
    try {
      const list = await invokeCmd(CMD.CICD_CONVERSATION_LIST, {});
      set({
        byThread: Object.fromEntries(list.map((item) => [item.threadId, item])),
        loaded: true,
      });
    } catch (error) {
      logger.warn("[cicd] 读取 CI/CD 对话失败:", error);
    }
  },
  bind: async (threadId, repoRoot) => {
    const record = await invokeCmd(CMD.CICD_CONVERSATION_BIND, {
      threadId,
      repoRoot,
      scopeToken: requireAccountScopeToken(),
    });
    set((s) => ({ byThread: { ...s.byThread, [record.threadId]: record } }));
    return record;
  },
}));

const EMPTY_IDS: ReadonlySet<string> = new Set();
let cachedSource: Record<string, CicdConversation> | null = null;
let cachedIds: ReadonlySet<string> = EMPTY_IDS;

/** 已绑定的对话 id 集合；绑定表不变时返回同一个对象，供 `useMemo` 依赖。 */
export function selectCicdThreadIds(state: CicdConversationState): ReadonlySet<string> {
  if (state.byThread !== cachedSource) {
    cachedSource = state.byThread;
    cachedIds = new Set(Object.keys(state.byThread));
  }
  return cachedIds;
}

/** 侧栏用：首次挂载时从宿主拉一次绑定，返回已绑定的对话 id 集合。 */
export function useCicdThreadIds(): ReadonlySet<string> {
  const loaded = useCicdConversationStore((s) => s.loaded);
  const load = useCicdConversationStore((s) => s.load);
  useEffect(() => {
    if (!loaded) void load();
  }, [loaded, load]);
  return useCicdConversationStore(selectCicdThreadIds);
}
