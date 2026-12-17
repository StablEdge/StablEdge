/**
 * 合并分支与冲突面板（§4.8）：合并到当前分支、标记已解决、中止合并、完成合并、删除已恢复的暂存，
 * 以及「让 Agent 处理」（§4.9）。
 *
 * 冲突列表不在这里缓存：面板每次按 `gitStore` 里最新的 `conflicts` / `operation` 重画，
 * Agent 在终端里解决冲突后，靠 `git_repo_changed` / 窗口焦点刷新自动切到「完成合并」可用。
 */
import { create } from "zustand";
import type { GitMergeRequest, GitStashEntry } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { invokeCmd } from "../../platform/invoke";
import { useGitStore } from "../../stores/gitStore";
import { type AssistTarget, handToAgent } from "./gitAssist";
import { errorNotice, type GitNotice, isCode, notice, rootKey } from "./gitActionsNotice";
import { useGitActionsStore } from "./gitActionsStore";
import { useGitPublishStore } from "./gitPublishStore";

/** `gitActionsStore.restoreStash` 干净恢复时的提示键。 */
const RESTORED_NOTICE_KEY = "gitActions.notice.restored";
/** `gitActionsStore.restoreStash` 恢复产生冲突时的提示键。 */
const RESTORE_CONFLICT_NOTICE_KEY = "gitActions.notice.restoreConflict";

export type MergeBusy = "merge" | "abort" | "resolve" | "drop" | "assist";

/** 宿主说目录里有对话在跑：面板里再确认一次后带 `confirmed = true` 重发。 */
export type ActivityRetry =
  | { kind: "abort"; root: string }
  | { kind: "merge"; root: string; request: GitMergeRequest };

interface GitMergeState {
  panelRoot: string | null;
  busyByRoot: Record<string, MergeBusy>;
  error: GitNotice | null;
  /** 文件里还有冲突标记，等用户确认后强制标记。 */
  markersPrompt: { root: string; paths: string[] } | null;
  abortConfirm: string | null;
  activityRetry: ActivityRetry | null;
  /** 合并前工作区有改动：让用户选「打开提交面板」或「暂存后合并」（§4.8.1）。 */
  dirtyMerge: { root: string; request: GitMergeRequest } | null;
  /** 恢复时产生冲突的暂存：冲突全部解决后提示删除它（按提交号定位）。 */
  stashByRoot: Record<string, GitStashEntry>;

  openPanel: (root: string) => void;
  closePanel: () => void;
  merge: (root: string, request: GitMergeRequest, confirmed?: boolean) => Promise<void>;
  markResolved: (root: string, paths: string[], force?: boolean) => Promise<void>;
  askAbort: (root: string | null) => void;
  abort: (root: string, confirmed?: boolean) => Promise<void>;
  finishMerge: (root: string) => void;
  dropStash: (root: string) => Promise<void>;
  forgetStash: (root: string) => void;
  assist: (root: string, target: AssistTarget) => Promise<void>;
  dismissMarkers: () => void;
  dismissActivity: () => void;
  dismissDirtyMerge: () => void;
}

function setNotice(next: GitNotice): void {
  useGitActionsStore.setState({ notice: next });
}

export const useGitMergeStore = create<GitMergeState>((set, get) => {
  async function guarded(root: string, op: MergeBusy, run: () => Promise<void>): Promise<void> {
    const key = rootKey(root);
    if (get().busyByRoot[key]) return;
    set((s) => ({ busyByRoot: { ...s.busyByRoot, [key]: op }, error: null }));
    try {
      await run();
    } catch (error) {
      set({ error: errorNotice(error) });
    } finally {
      set((s) => {
        const { [key]: _done, ...rest } = s.busyByRoot;
        return { busyByRoot: rest };
      });
    }
  }

  const refresh = (root: string) => useGitStore.getState().refresh(root);

  return {
    panelRoot: null,
    busyByRoot: {},
    error: null,
    markersPrompt: null,
    abortConfirm: null,
    activityRetry: null,
    dirtyMerge: null,
    stashByRoot: {},

    openPanel: (root) => set({ panelRoot: root, error: null }),
    closePanel: () =>
      set({
        panelRoot: null,
        error: null,
        markersPrompt: null,
        abortConfirm: null,
        activityRetry: null,
      }),

    merge: (root, request, confirmed = false) =>
      guarded(root, "merge", async () => {
        set({ activityRetry: null, dirtyMerge: null });
        try {
          const result = await invokeCmd(CMD.GIT_MERGE, { root, request, confirmed });
          if (result.outcome === "conflict") {
            set({ panelRoot: root });
            setNotice(
              notice("error", "gitActions.notice.mergeConflict", {
                count: result.conflicts.length,
              }),
            );
          } else {
            setNotice(
              notice("success", `gitActions.notice.merge.${result.outcome}`, {
                branch: request.branch,
              }),
            );
          }
          if (result.restorableStash) {
            useGitActionsStore.setState({ restorePrompt: { root, entry: result.restorableStash } });
          }
        } catch (error) {
          if (isCode(error, ERROR_CODE.GIT_OPS_WORKSPACE_ACTIVE)) {
            set({ activityRetry: { kind: "merge", root, request } });
          } else if (isCode(error, ERROR_CODE.GIT_OPS_DIRTY_TREE) && !request.stashFirst) {
            set({ dirtyMerge: { root, request } });
          } else {
            setNotice(errorNotice(error));
          }
        }
        await refresh(root);
      }),

    markResolved: (root, paths, force = false) =>
      guarded(root, "resolve", async () => {
        set({ markersPrompt: null });
        const result = await invokeCmd(CMD.GIT_MARK_RESOLVED, { root, paths, force });
        if (result.withMarkers.length > 0 && !force) {
          set({ markersPrompt: { root, paths: result.withMarkers } });
        }
        await refresh(root);
      }),

    askAbort: (root) => set({ abortConfirm: root }),

    abort: (root, confirmed = false) =>
      guarded(root, "abort", async () => {
        set({ abortConfirm: null, activityRetry: null });
        try {
          await invokeCmd(CMD.GIT_MERGE_ABORT, { root, confirmed });
          setNotice(notice("info", "gitActions.notice.mergeAborted"));
          set({ panelRoot: null });
        } catch (error) {
          if (!isCode(error, ERROR_CODE.GIT_OPS_WORKSPACE_ACTIVE)) throw error;
          set({ activityRetry: { kind: "abort", root } });
        }
        await refresh(root);
      }),

    finishMerge: (root) => {
      set({ panelRoot: null });
      useGitPublishStore.getState().openCommit(root, "merge");
    },

    dropStash: (root) =>
      guarded(root, "drop", async () => {
        const entry = get().stashByRoot[rootKey(root)];
        if (!entry) return;
        await invokeCmd(CMD.GIT_STASH_DROP, { root, commit: entry.commit });
        get().forgetStash(root);
        setNotice(notice("success", "gitActions.notice.stashDropped"));
        set({ panelRoot: null });
      }),

    forgetStash: (root) =>
      set((s) => {
        const { [rootKey(root)]: _gone, ...rest } = s.stashByRoot;
        return { stashByRoot: rest };
      }),

    assist: (root, target) =>
      guarded(root, "assist", async () => {
        const operation = useGitStore.getState().snapshotForPath(root)?.operation;
        await handToAgent(
          root,
          {
            scenario: operation === "conflicted" ? "stash_conflict" : "merge_conflict",
            detail: null,
            files: [],
            extra: [],
          },
          target,
        );
        set({ panelRoot: null });
      }),

    dismissMarkers: () => set({ markersPrompt: null }),
    dismissActivity: () => set({ activityRetry: null }),
    dismissDirtyMerge: () => set({ dirtyMerge: null }),
  };
});

/** 每个仓库最近一次「恢复暂存」提示里的条目（用户确认占用后重发时提示已被清掉，仍要用它）。 */
const promptedStash = new Map<string, GitStashEntry>();
/** 每个仓库开始恢复时的提示：恢复结束时据此判断这次恢复的结果提示。 */
const noticeAtRestoreStart = new Map<string, GitNotice | null>();

/**
 * 只在「恢复暂存」确实产生冲突时记下这条暂存，冲突全部解决后据此提示删除它。
 * 恢复失败、被占用拦下或用户取消时不记，避免之后把还装着用户改动的暂存当成可删；
 * 干净恢复时宿主已删除暂存，这里随之忘掉。
 */
useGitActionsStore.subscribe((state, prev) => {
  if (state.restorePrompt) {
    promptedStash.set(rootKey(state.restorePrompt.root), state.restorePrompt.entry);
  }
  for (const [key, op] of Object.entries(state.busyByRoot)) {
    if (op === "restore" && prev.busyByRoot[key] !== "restore") {
      noticeAtRestoreStart.set(key, prev.notice);
    }
  }
  for (const [key, op] of Object.entries(prev.busyByRoot)) {
    if (op !== "restore" || state.busyByRoot[key] === "restore") continue;
    const outcome = state.notice !== noticeAtRestoreStart.get(key) ? state.notice?.key : undefined;
    noticeAtRestoreStart.delete(key);
    const entry = promptedStash.get(key);
    if (outcome === RESTORE_CONFLICT_NOTICE_KEY && entry) {
      promptedStash.delete(key);
      useGitMergeStore.setState((s) => ({ stashByRoot: { ...s.stashByRoot, [key]: entry } }));
    } else if (outcome === RESTORED_NOTICE_KEY) {
      promptedStash.delete(key);
      useGitMergeStore.setState((s) => {
        const { [key]: _gone, ...rest } = s.stashByRoot;
        return { stashByRoot: rest };
      });
    }
  }
});
