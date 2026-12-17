/**
 * 在独立工作树里继续的对话（会话 Fork 时选了「在独立工作树中继续」）。
 *
 * 宿主是唯一来源（`thread_worktree_list`）；这里缓存一份，并跟踪当前激活对话的工作树：
 * 文件树与 Git 面板据此把原项目根换成工作树里的同一目录（{@link followWorktreeRoot}）。
 * 模型从访问范围（head 的 `scope`）得知工作树，前端不再往消息里拼说明。
 */
import { create } from "zustand";
import type { ThreadWorktreeFinished, ThreadWorktreeInfo } from "../../generated/commands";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";

interface ThreadWorktreeState {
  byThread: Record<string, ThreadWorktreeInfo>;
  /** 当前激活对话所在的工作树。 */
  active: ThreadWorktreeInfo | null;
  /** 刚结束的工作树结果，提示条展示到用户关掉。 */
  finishedByThread: Record<string, ThreadWorktreeFinished>;
  finishErrorByThread: Record<string, string>;
  refresh: () => Promise<void>;
  setActiveThread: (threadId: string | null) => void;
  finish: (threadId: string, message: string) => Promise<ThreadWorktreeFinished | null>;
  dismissFinished: (threadId: string) => void;
}

let activeThreadId: string | null = null;

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _drop, ...rest } = record;
  return rest;
}

export const useThreadWorktreeStore = create<ThreadWorktreeState>((set, get) => ({
  byThread: {},
  active: null,
  finishedByThread: {},
  finishErrorByThread: {},

  refresh: async () => {
    try {
      const state = await invokeCmd(CMD.THREAD_WORKTREE_LIST, {});
      const byThread = Object.fromEntries(state.sessions.map((info) => [info.threadId, info]));
      set({
        byThread,
        active: activeThreadId ? (byThread[activeThreadId] ?? null) : null,
      });
    } catch (error) {
      logger.warn("[worktree] 拉取对话工作树失败:", error);
    }
  },

  setActiveThread: (threadId) => {
    activeThreadId = threadId;
    const active = threadId ? (get().byThread[threadId] ?? null) : null;
    if (active !== get().active) set({ active });
  },

  finish: async (threadId, message) => {
    set((s) => ({ finishErrorByThread: without(s.finishErrorByThread, threadId) }));
    try {
      const done = await invokeCmd(CMD.THREAD_WORKTREE_FINISH, {
        threadId,
        message,
        scopeToken: requireAccountScopeToken(),
      });
      set((s) => ({ finishedByThread: { ...s.finishedByThread, [threadId]: done } }));
      await get().refresh();
      return done;
    } catch (error) {
      logger.warn(`[worktree] 结束工作树失败 thread=${threadId}:`, error);
      set((s) => ({
        finishErrorByThread: { ...s.finishErrorByThread, [threadId]: errorText(error) },
      }));
      return null;
    }
  },

  dismissFinished: (threadId) =>
    set((s) => ({ finishedByThread: without(s.finishedByThread, threadId) })),
}));

function sameDir(left: string, right: string): boolean {
  const norm = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "").toLocaleLowerCase();
  return norm(left) === norm(right);
}

/** 激活对话在工作树里、且 `root` 正是它的原项目根时，换成工作树里的同一目录。 */
export function followWorktreeRoot(
  root: string | null | undefined,
  active: ThreadWorktreeInfo | null = useThreadWorktreeStore.getState().active,
): string | null {
  if (!root) return root ?? null;
  return active && sameDir(active.originRoot, root) ? active.projectRoot : root;
}

/** {@link followWorktreeRoot} 的订阅版，供面板渲染期使用。 */
export function useFollowedRoot(root: string | null | undefined): string | null {
  const active = useThreadWorktreeStore((s) => s.active);
  return followWorktreeRoot(root, active);
}
