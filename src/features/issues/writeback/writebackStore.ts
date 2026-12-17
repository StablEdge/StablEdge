/**
 * 回写来源（Q175-D4）前端状态：已打开过的任务的回写视图、列表行要提示的回写、确认弹窗。
 *
 * 真相在宿主 `issues.db`（回复队列）；宿主改完广播 `ISSUE_CHANGED`，由 `useIssueHostEvents`
 * 调 `refresh` 重读。账号作用域代号变了，迟到的结果直接丢弃；登出时由 `resetUserStores` 重置。
 */
import { create } from "zustand";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../../../platform/accountScope";
import {
  getIssueWriteback,
  listWritebackAttention,
  openWriteback,
  retryWriteback,
  sendWriteback,
  skipWriteback,
  type IssueWritebackView,
  type WritebackState,
} from "../../../platform/issueWritebackCommands";
import { logger } from "../../../platform/log";

interface WritebackStoreState {
  /** 按任务 id 缓存的回写视图（只缓存打开过详情的任务）。 */
  views: Record<string, IssueWritebackView>;
  /** 回写等本人处理的任务：`draft` 等确认、`failed` 没发出去。 */
  attention: Record<string, WritebackState>;
  /** 确认弹窗正开着的任务。 */
  dialogIssueId: string | null;
  /** 已自动弹过确认框的草稿（按 effectId），同一条草稿只自动弹一次。 */
  prompted: Record<string, true>;

  load: (issueId: string) => Promise<void>;
  refresh: () => Promise<void>;
  /** 点「回复来源」：建（或复用）草稿并打开弹窗。 */
  open: (issueId: string) => Promise<void>;
  /** 打开已有草稿的弹窗（自动弹出时用），并记下已弹过。 */
  showDialog: (issueId: string, effectId: string | null) => void;
  closeDialog: () => void;
  send: (effectId: string, body: string) => Promise<void>;
  skip: (effectId: string) => Promise<void>;
  retry: (effectId: string) => Promise<void>;
}

const INITIAL = {
  views: {} as Record<string, IssueWritebackView>,
  attention: {} as Record<string, WritebackState>,
  dialogIssueId: null as string | null,
  prompted: {} as Record<string, true>,
};

export const useWritebackStore = create<WritebackStoreState>()((set, get) => {
  const apply = (view: IssueWritebackView | null, generation: number) => {
    if (!view || !isCurrentAccountScopeGeneration(generation)) return;
    set((state) => ({ views: { ...state.views, [view.issueId]: view } }));
  };

  const loadAttention = async (generation: number) => {
    const rows = await listWritebackAttention();
    if (!isCurrentAccountScopeGeneration(generation)) return;
    set({ attention: Object.fromEntries(rows.map((row) => [row.issueId, row.state])) });
  };

  /** 写命令之后：先用返回的视图就地替换，再重读提示列表（事件也会触发，重读是幂等的）。 */
  const afterWrite = async (view: IssueWritebackView | null, generation: number) => {
    apply(view, generation);
    await loadAttention(generation).catch((error: unknown) => {
      logger.warn("[issues] writeback attention refresh failed", error);
    });
  };

  return {
    ...INITIAL,

    load: async (issueId) => {
      const generation = currentAccountScopeGeneration();
      apply(await getIssueWriteback(issueId), generation);
    },

    refresh: async () => {
      const generation = currentAccountScopeGeneration();
      const loaded = Object.keys(get().views);
      const results = await Promise.allSettled([
        loadAttention(generation),
        ...loaded.map(async (issueId) => apply(await getIssueWriteback(issueId), generation)),
      ]);
      for (const result of results) {
        if (result.status === "rejected") {
          logger.warn("[issues] writeback refresh failed", result.reason);
        }
      }
    },

    open: async (issueId) => {
      const generation = currentAccountScopeGeneration();
      const view = await openWriteback(issueId);
      await afterWrite(view, generation);
      if (!isCurrentAccountScopeGeneration(generation)) return;
      get().showDialog(issueId, view?.effectId ?? null);
    },

    showDialog: (issueId, effectId) =>
      set((state) => ({
        dialogIssueId: issueId,
        prompted: effectId ? { ...state.prompted, [effectId]: true } : state.prompted,
      })),

    closeDialog: () => set({ dialogIssueId: null }),

    send: async (effectId, body) => {
      const generation = currentAccountScopeGeneration();
      await afterWrite(await sendWriteback(effectId, body), generation);
      set({ dialogIssueId: null });
    },

    skip: async (effectId) => {
      const generation = currentAccountScopeGeneration();
      await afterWrite(await skipWriteback(effectId), generation);
      set({ dialogIssueId: null });
    },

    retry: async (effectId) => {
      const generation = currentAccountScopeGeneration();
      await afterWrite(await retryWriteback(effectId), generation);
    },
  };
});
