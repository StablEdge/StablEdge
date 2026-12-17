/**
 * Git 状态栏的写操作（P1）：列分支、切换 / 新建 / 跟踪远程、自动暂存恢复、fetch / pull、分支工作树。
 *
 * 前端不执行 git，全部经宿主命令（`git_ops` 域）。会整体替换目录文件的操作先以 `confirmed = false`
 * 发出；宿主返回 `GIT_OPS_WORKSPACE_ACTIVE` 时查 `git_workspace_activity` 列出占用方交给确认弹窗，
 * 用户确认后带 `confirmed = true` 重发（宿主入口会再校验一次）。
 */
import { create } from "zustand";
import type { WorkspaceActivityItem } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { useGitStore } from "../../stores/gitStore";
import { errorNotice, isCode, notice, rootKey } from "./gitActionsNotice";
import type { GitActionsState } from "./gitActionsState";
import type { ActivityAction, ActivityConfirm, GitOp } from "./gitActionsTypes";
import { createWorktreeActions } from "./gitWorktreeActions";

export { rootKey, type GitNotice, type GitNoticeTone } from "./gitActionsNotice";
export type { GitActionsState } from "./gitActionsState";
export type {
  ActivityAction,
  ActivityConfirm,
  BranchTarget,
  DirtyPrompt,
  GitOp,
} from "./gitActionsTypes";

/** 每个仓库最近一次列分支的序号：较早发起、较晚返回的结果丢弃。 */
const branchSeq = new Map<string, number>();

export const useGitActionsStore = create<GitActionsState>((set, get) => {
  /** 同一仓库同时只跑一个操作（宿主也有互斥，这里只是避免连点）。 */
  async function guarded(root: string, op: GitOp, run: () => Promise<void>): Promise<void> {
    const key = rootKey(root);
    if (get().busyByRoot[key]) return;
    set((s) => ({ busyByRoot: { ...s.busyByRoot, [key]: op } }));
    try {
      await run();
    } finally {
      set((s) => {
        const { [key]: _done, ...rest } = s.busyByRoot;
        return { busyByRoot: rest };
      });
    }
  }

  /** 宿主说目录里有东西在跑：查占用方，交给确认弹窗。 */
  async function askActivity(
    root: string,
    action: ActivityAction,
    proceed: () => Promise<void>,
    worktree?: ActivityConfirm["worktree"],
  ): Promise<void> {
    let items: WorkspaceActivityItem[] = [];
    try {
      items = (await invokeCmd(CMD.GIT_WORKSPACE_ACTIVITY, { root })).items;
    } catch (error) {
      logger.warn("[git-actions] 查询运行占用失败:", error);
    }
    set({ activityConfirm: { root, action, items, proceed, worktree } });
  }

  async function afterWrite(root: string): Promise<void> {
    await useGitStore.getState().refresh(root);
    await get().loadBranches(root);
  }

  return {
    ...createWorktreeActions({ set, get, guarded, askActivity }),
    busyByRoot: {},
    branchesByRoot: {},
    worktreesByRoot: {},
    notice: null,
    activityConfirm: null,
    dirtyPrompt: null,
    divergedRoot: null,
    restorePrompt: null,

    loadBranches: async (root) => {
      const key = rootKey(root);
      const seq = (branchSeq.get(key) ?? 0) + 1;
      branchSeq.set(key, seq);
      try {
        const branches = await invokeCmd(CMD.GIT_BRANCHES, { root });
        if (branchSeq.get(key) !== seq) return;
        set((s) => ({ branchesByRoot: { ...s.branchesByRoot, [key]: branches } }));
      } catch (error) {
        logger.warn(`[git-actions] 列分支失败 (${root}):`, error);
        if (branchSeq.get(key) === seq) set({ notice: errorNotice(error) });
      }
    },

    fetch: (root) =>
      guarded(root, "fetch", async () => {
        try {
          const { tracking } = await invokeCmd(CMD.GIT_FETCH, { root, remote: null });
          set({
            notice: notice("success", "gitActions.notice.fetched", {
              ahead: tracking.ahead,
              behind: tracking.behind,
            }),
          });
          await afterWrite(root);
        } catch (error) {
          set({ notice: errorNotice(error) });
        }
      }),

    pull: (root, mode, confirmed = false) =>
      guarded(root, "pull", async () => {
        try {
          const result = await invokeCmd(CMD.GIT_PULL, { root, mode, confirmed });
          if (result.outcome === "conflict") {
            set({
              notice: notice(
                "error",
                "gitActions.notice.pullConflict",
                { count: result.conflicts.length },
                result.conflicts.join("\n"),
              ),
            });
          } else {
            set({
              notice: notice(
                result.outcome === "updated" ? "success" : "info",
                result.outcome === "updated"
                  ? "gitActions.notice.pulled"
                  : "gitActions.notice.upToDate",
              ),
            });
          }
          await afterWrite(root);
        } catch (error) {
          if (isCode(error, ERROR_CODE.GIT_OPS_WORKSPACE_ACTIVE)) {
            await askActivity(root, "pull", () => get().pull(root, mode, true));
          } else if (isCode(error, ERROR_CODE.GIT_OPS_PULL_NOT_FF)) {
            set({ divergedRoot: root });
          } else {
            set({ notice: errorNotice(error) });
          }
        }
      }),

    requestSwitch: async (root, originRoot, target) => {
      // 以最新的状态快照为准（分支列表里的 dirty 可能是打开面板时的旧值）。
      const changes = useGitStore.getState().snapshotForPath(root)?.changes;
      if (changes ? changes.length > 0 : get().branchesByRoot[rootKey(root)]?.dirty) {
        set({ dirtyPrompt: { root, originRoot, target } });
        return;
      }
      await get().switchBranch(root, originRoot, { ...target, dirtyStrategy: "carry" });
    },

    switchBranch: (root, originRoot, request, confirmed = false) =>
      guarded(root, "switch", async () => {
        set({ dirtyPrompt: null });
        try {
          const result = await invokeCmd(CMD.GIT_SWITCH_BRANCH, { root, request, confirmed });
          set({
            notice: notice(
              "success",
              result.stashed ? "gitActions.notice.switchedStashed" : "gitActions.notice.switched",
              { branch: result.branch },
            ),
            restorePrompt: result.restorableStash ? { root, entry: result.restorableStash } : null,
          });
          await afterWrite(root);
        } catch (error) {
          if (isCode(error, ERROR_CODE.GIT_OPS_WORKSPACE_ACTIVE)) {
            await askActivity(
              root,
              "switch",
              () => get().switchBranch(root, originRoot, request, true),
              {
                originRoot,
                request: { branch: request.branch, create: request.create, track: request.track },
              },
            );
          } else {
            set({ notice: errorNotice(error) });
          }
        }
      }),

    restoreStash: (root, commit, confirmed = false) =>
      guarded(root, "restore", async () => {
        set({ restorePrompt: null });
        try {
          const result = await invokeCmd(CMD.GIT_STASH_RESTORE, { root, commit, confirmed });
          set({
            notice: result.restored
              ? notice("success", "gitActions.notice.restored")
              : notice(
                  "error",
                  "gitActions.notice.restoreConflict",
                  { count: result.conflicts.length },
                  result.conflicts.join("\n"),
                ),
          });
          await afterWrite(root);
        } catch (error) {
          if (isCode(error, ERROR_CODE.GIT_OPS_WORKSPACE_ACTIVE)) {
            await askActivity(root, "restore", () => get().restoreStash(root, commit, true));
          } else {
            set({ notice: errorNotice(error) });
          }
        }
      }),

    setDiverged: (root) => set({ divergedRoot: root }),
    dismissNotice: () => set({ notice: null }),
    dismissDirty: () => set({ dirtyPrompt: null }),
    dismissActivity: () => set({ activityConfirm: null }),
    dismissRestore: () => set({ restorePrompt: null }),
  };
});
