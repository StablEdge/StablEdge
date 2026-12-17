/**
 * 本对话子代理分支（任务分支 + 集成分支）的前端缓存。
 *
 * 真相在宿主的分支表；宿主在分支变了之后广播 `sandbox_branches_changed`（`subagentBranchEvents.ts`），
 * 这里另外在 `subagent_tool` 结果、`worker_done` 到达、回答结束和卡片操作之后重新拉列表
 * （设计见《子代理状态与组合方案》§2.4.2）。
 */
import { create } from "zustand";
import type { ApplyOutcome, BranchMergeOutcome, BranchView } from "../../generated/commands";
import { invokeCmd } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { useEditChangesStore } from "../../stores/editChangesStore";
import { scheduleFileMutationRefresh } from "../../stores/streamHandlers/fileRefresh";
import { BRANCH_KIND_INTEGRATION, BRANCH_REFRESH_DELAY_MS } from "./constants";

export interface ApplyRequest {
  /** 执行根目录已切到别的分支时，确认应用到当前分支。 */
  targetBranchOverride?: boolean;
  /** 执行根目录已不存在时，用户另选的同仓库目录。 */
  targetRoot?: string | null;
  /** 应用哪个仓库的集成分支（`BranchView.repo_key`）；本对话只有一条时可省略。 */
  repoKey?: string | null;
}

interface SubagentBranchState {
  branchesByThread: Record<string, BranchView[]>;
  refresh: (threadId: string) => Promise<void>;
  scheduleRefresh: (threadId: string) => void;
  merge: (threadId: string, name: string) => Promise<BranchMergeOutcome>;
  discard: (threadId: string, name: string) => Promise<void>;
  apply: (threadId: string, request?: ApplyRequest) => Promise<ApplyOutcome>;
}

const EMPTY: BranchView[] = [];
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const generations = new Map<string, number>();

function joinPath(root: string, relative: string): string {
  const separator = root.includes("\\") ? "\\" : "/";
  const tail = relative.replace(/[\\/]/g, separator);
  return root.endsWith(separator) ? `${root}${tail}` : `${root}${separator}${tail}`;
}

export const useSubagentBranchStore = create<SubagentBranchState>()((set, get) => ({
  branchesByThread: {},
  refresh: async (threadId) => {
    const generation = (generations.get(threadId) ?? 0) + 1;
    generations.set(threadId, generation);
    const list = await invokeCmd(CMD.SUBAGENT_BRANCH_LIST, { threadId });
    if (generations.get(threadId) !== generation) return;
    const branches = Array.isArray(list?.branches) ? list.branches : EMPTY;
    set((state) => ({ branchesByThread: { ...state.branchesByThread, [threadId]: branches } }));
  },
  scheduleRefresh: (threadId) => {
    if (timers.has(threadId)) return;
    timers.set(
      threadId,
      setTimeout(() => {
        timers.delete(threadId);
        void get()
          .refresh(threadId)
          .catch(() => undefined);
      }, BRANCH_REFRESH_DELAY_MS),
    );
  },
  merge: async (threadId, name) => {
    try {
      return await invokeCmd(CMD.SUBAGENT_BRANCH_MERGE, {
        threadId,
        name,
        strategy: null,
        scopeToken: requireAccountScopeToken(),
      });
    } finally {
      await get()
        .refresh(threadId)
        .catch(() => undefined);
    }
  },
  discard: async (threadId, name) => {
    try {
      await invokeCmd(CMD.SUBAGENT_BRANCH_DELETE, {
        threadId,
        name,
        scopeToken: requireAccountScopeToken(),
      });
    } finally {
      await get()
        .refresh(threadId)
        .catch(() => undefined);
    }
  },
  apply: async (threadId, request = {}) => {
    try {
      const outcome = await invokeCmd(CMD.SUBAGENT_INTEGRATION_APPLY, {
        threadId,
        targetBranchOverride: request.targetBranchOverride ?? false,
        targetRoot: request.targetRoot ?? null,
        repoKey: request.repoKey ?? null,
        scopeToken: requireAccountScopeToken(),
      });
      if (outcome.status === "applied") {
        outcome.files.forEach((file) =>
          scheduleFileMutationRefresh(joinPath(outcome.target_root, file)),
        );
        await useEditChangesStore
          .getState()
          .refresh(threadId)
          .catch(() => undefined);
      }
      return outcome;
    } finally {
      await get()
        .refresh(threadId)
        .catch(() => undefined);
    }
  },
}));

export function branchesFor(state: SubagentBranchState, threadId: string | null): BranchView[] {
  return threadId ? (state.branchesByThread[threadId] ?? EMPTY) : EMPTY;
}

/** 本对话的集成分支：每个仓库一条（方案 §2.4 按仓库集成）。 */
export function integrationBranchesOf(branches: BranchView[]): BranchView[] {
  return branches.filter((branch) => branch.kind === BRANCH_KIND_INTEGRATION);
}

/** 流事件入口：子代理工具结果 / 子代理结束后分支列表可能变了。 */
export function noteSubagentBranchActivity(threadId: string | null | undefined): void {
  if (threadId) useSubagentBranchStore.getState().scheduleRefresh(threadId);
}
