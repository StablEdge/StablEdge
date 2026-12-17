/**
 * Git 状态栏里的分支工作树操作：列出、为分支打开工作树并新开对话绑定、关闭、解绑对话。
 *
 * 从 `gitActionsStore` 拆出，共用它的仓库互斥（`guarded`）与占用确认（`askActivity`）。
 */
import type { StoreApi } from "zustand";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { useChatStore } from "../../stores/chatStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { useThreadWorktreeStore } from "../thread-worktree/threadWorktreeStore";
import { errorNotice, isCode, notice, rootKey } from "./gitActionsNotice";
import type { GitActionsState } from "./gitActionsState";
import type { ActivityAction, GitOp } from "./gitActionsTypes";

export interface WorktreeActionsContext {
  set: StoreApi<GitActionsState>["setState"];
  get: StoreApi<GitActionsState>["getState"];
  guarded: (root: string, op: GitOp, run: () => Promise<void>) => Promise<void>;
  askActivity: (
    root: string,
    action: ActivityAction,
    proceed: () => Promise<void>,
  ) => Promise<void>;
}

export type WorktreeActions = Pick<
  GitActionsState,
  "loadWorktrees" | "openInWorktree" | "closeWorktree" | "unbindThread"
>;

/** 绑定没成功时，刚新开的对话里什么都没有，留着只会在侧栏多一个空对话。 */
function discardUnboundThread(threadId: string): void {
  useChatStore
    .getState()
    .deleteThread(threadId)
    .catch((error: unknown) => {
      logger.warn(`[git-actions] 清理未绑定的新对话失败 thread=${threadId}:`, error);
    });
}

export function createWorktreeActions({
  set,
  get,
  guarded,
  askActivity,
}: WorktreeActionsContext): WorktreeActions {
  return {
    loadWorktrees: async (originRoot) => {
      try {
        const { worktrees } = await invokeCmd(CMD.GIT_WORKTREE_LIST, { root: originRoot });
        set((s) => ({
          worktreesByRoot: { ...s.worktreesByRoot, [rootKey(originRoot)]: worktrees },
        }));
      } catch (error) {
        logger.warn(`[git-actions] 列工作树失败 (${originRoot}):`, error);
      }
    },

    openInWorktree: (originRoot, request) =>
      guarded(originRoot, "worktree", async () => {
        set({ activityConfirm: null, dirtyPrompt: null });
        let unboundThreadId: string | null = null;
        try {
          const opened = await invokeCmd(CMD.GIT_WORKTREE_OPEN_BRANCH, {
            root: originRoot,
            request,
          });
          const workspaceUuid = useWorkspaceStore.getState().state?.active_workspace?.uuid ?? null;
          const threadId = useChatStore.getState().createThread(workspaceUuid);
          unboundThreadId = threadId;
          await invokeCmd(CMD.GIT_WORKTREE_BIND_THREAD, {
            root: originRoot,
            id: opened.worktree.id,
            threadId,
            confirmed: true,
          });
          unboundThreadId = null;
          await useThreadWorktreeStore.getState().refresh();
          set({
            notice: notice(
              "success",
              opened.reused
                ? "gitActions.notice.worktreeReused"
                : "gitActions.notice.worktreeOpened",
              { branch: opened.worktree.branch },
            ),
          });
          await get().loadWorktrees(originRoot);
        } catch (error) {
          if (unboundThreadId) discardUnboundThread(unboundThreadId);
          set({ notice: errorNotice(error) });
        }
      }),

    closeWorktree: (originRoot, id, confirmed = false) =>
      guarded(originRoot, "worktree", async () => {
        try {
          const closed = await invokeCmd(CMD.GIT_WORKTREE_CLOSE, {
            root: originRoot,
            id,
            confirmed,
          });
          await useThreadWorktreeStore.getState().refresh();
          set({
            notice: notice("success", "gitActions.notice.worktreeClosed", {
              branch: closed.branch,
            }),
          });
          await get().loadWorktrees(originRoot);
        } catch (error) {
          if (isCode(error, ERROR_CODE.GIT_OPS_WORKSPACE_ACTIVE)) {
            const dir = get().worktreesByRoot[rootKey(originRoot)]?.find((w) => w.id === id)?.dir;
            await askActivity(dir ?? originRoot, "worktreeClose", () =>
              get().closeWorktree(originRoot, id, true),
            );
          } else {
            set({ notice: errorNotice(error) });
          }
        }
      }),

    unbindThread: async (originRoot, threadId) => {
      try {
        await invokeCmd(CMD.GIT_WORKTREE_UNBIND_THREAD, {
          root: originRoot,
          threadId,
          confirmed: true,
        });
        await useThreadWorktreeStore.getState().refresh();
        await get().loadWorktrees(originRoot);
      } catch (error) {
        set({ notice: errorNotice(error) });
      }
    },
  };
}
