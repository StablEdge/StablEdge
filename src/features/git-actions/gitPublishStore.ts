/**
 * 提交与推送（§4.3–§4.5、§6.2）：提交弹窗的勾选 / 提交信息草稿、AI 起草、提交、提交并推送、单独推送。
 *
 * - 勾选与草稿按仓库保存，弹窗关掉再开会还原，提交成功后清空；未跟踪文件默认不勾选。
 * - 推送失败时保留已完成的提交，结果留在弹窗 / 状态栏提示里，可单独重试推送。
 * - 推送成功后先交给 CI/CD 登记跟踪（宿主跟踪器接手后不再前端轮询 CI），
 *   再交给平台 store 查合并请求；CI/CD 未接手时（如 Gitee）由平台 store 限时轮询 CI（§4.10.3 / §4.10.5）。
 */
import { create } from "zustand";
import type {
  CommitMode,
  GitChange,
  GitPushRequest,
  GitPushResponse,
} from "../../generated/commands";
import { getLocale } from "../../i18n";
import { CMD } from "../../platform/commands";
import { CommandError, invokeCmd } from "../../platform/invoke";
import { useChatStore } from "../../stores/chatStore";
import { useGitStore } from "../../stores/gitStore";
import { resolveThreadModelKey, useModelStore } from "../../stores/modelStore";
import { errorNotice, type GitNotice, notice, rootKey } from "./gitActionsNotice";
import { useGitActionsStore } from "./gitActionsStore";
import { useForgeStore } from "./forgeStore";
import { useCicdStore } from "../cicd/cicdStore";

export type PublishBusy = "commit" | "push" | "suggest";

export interface CommitDraft {
  /** 用户显式改过的勾选；没改过的文件按「已跟踪勾选、未跟踪不勾选」。 */
  checked: Record<string, boolean>;
  message: string;
}

/** 弹窗里的失败：带宿主错误码，钩子失败等场景据此提供「让 Agent 处理」。 */
export interface PublishError {
  notice: GitNotice;
  code: string | null;
  /** 已提交、推送失败（§4.5）。 */
  committed: boolean;
}

interface GitPublishState {
  /** 打开中的提交弹窗（仓库根 + 模式）。 */
  dialog: { root: string; mode: CommitMode } | null;
  drafts: Record<string, CommitDraft>;
  busyByRoot: Record<string, PublishBusy>;
  error: PublishError | null;
  /** 最近一次推送结果（多地址时逐个展示）。 */
  pushResult: GitPushResponse | null;
  /** `error` / `pushResult` 所属仓库（rootKey）；弹窗只展示自己仓库的结果。 */
  resultRoot: string | null;

  openCommit: (root: string, mode?: CommitMode) => void;
  closeCommit: () => void;
  setChecked: (root: string, path: string, checked: boolean) => void;
  setAllChecked: (root: string, paths: readonly string[], checked: boolean) => void;
  setMessage: (root: string, message: string) => void;
  suggest: (root: string, paths: string[]) => Promise<void>;
  commit: (root: string, paths: string[], pushAfter: boolean) => Promise<void>;
  push: (root: string, request?: Partial<GitPushRequest>) => Promise<boolean>;
  cancel: (root: string) => Promise<void>;
}

const EMPTY_DRAFT: CommitDraft = { checked: {}, message: "" };

/** 文件是否勾选：显式选择优先，否则已跟踪的改动默认勾选、未跟踪的不勾选。 */
export function isChecked(draft: CommitDraft | undefined, change: GitChange): boolean {
  const explicit = draft?.checked[change.path];
  return explicit ?? change.status !== "untracked";
}

export type CheckState = "all" | "some" | "none";

/** 一组改动的勾选情况：全选 / 部分 / 未选（分组勾选框的三态）。 */
export function checkState(
  draft: CommitDraft | undefined,
  changes: readonly GitChange[],
): CheckState {
  const checked = changes.filter((change) => isChecked(draft, change)).length;
  if (checked === 0) return "none";
  return checked === changes.length ? "all" : "some";
}

/** 当前改动里被勾选的路径（已不存在的文件自然不在 `changes` 里，等于从勾选里去掉）。 */
export function checkedPaths(
  draft: CommitDraft | undefined,
  changes: readonly GitChange[],
): string[] {
  return changes.filter((change) => isChecked(draft, change)).map((change) => change.path);
}

function setNotice(next: GitNotice): void {
  useGitActionsStore.setState({ notice: next });
}

export const useGitPublishStore = create<GitPublishState>((set, get) => {
  function draftOf(root: string): CommitDraft {
    return get().drafts[rootKey(root)] ?? EMPTY_DRAFT;
  }

  function patchDraft(root: string, patch: Partial<CommitDraft>): void {
    const key = rootKey(root);
    set((s) => ({
      drafts: { ...s.drafts, [key]: { ...(s.drafts[key] ?? EMPTY_DRAFT), ...patch } },
    }));
  }

  async function guarded<T>(
    root: string,
    op: PublishBusy,
    run: () => Promise<T>,
  ): Promise<T | undefined> {
    const key = rootKey(root);
    if (get().busyByRoot[key]) return undefined;
    set((s) => ({ busyByRoot: { ...s.busyByRoot, [key]: op } }));
    try {
      return await run();
    } finally {
      set((s) => {
        const { [key]: _done, ...rest } = s.busyByRoot;
        return { busyByRoot: rest };
      });
    }
  }

  /** 写入某仓库的失败 / 推送结果；另一个仓库的迟到结果不会出现在当前弹窗里。 */
  function setResult(
    root: string,
    patch: { error?: PublishError | null; pushResult?: GitPushResponse | null },
  ): void {
    const key = rootKey(root);
    set((s) =>
      s.resultRoot === key
        ? { ...patch, resultRoot: key }
        : { error: null, pushResult: null, ...patch, resultRoot: key },
    );
  }

  /** 只关闭本仓库的弹窗：操作期间用户可能已切到另一个仓库的弹窗。 */
  function closeFor(root: string): void {
    const dialog = get().dialog;
    if (dialog && rootKey(dialog.root) === rootKey(root)) set({ dialog: null });
  }

  async function doPush(root: string, request: Partial<GitPushRequest>, committed: boolean) {
    const snapshot = useGitStore.getState().snapshotForPath(root);
    const unpublished = !snapshot?.tracking?.upstream;
    try {
      const result = await invokeCmd(CMD.GIT_PUSH, {
        root,
        request: {
          remote: request.remote ?? null,
          setUpstream: request.setUpstream ?? unpublished,
          url: request.url ?? null,
        },
      });
      setResult(root, { pushResult: result, error: null });
      setNotice(
        notice(
          result.outcome === "ok" ? "success" : "error",
          `gitActions.notice.push.${result.outcome}`,
          {
            branch: result.remoteBranch,
            remote: result.remote,
            count: result.results.filter((r) => r.ok).length,
            total: result.results.length,
          },
        ),
      );
      await useGitStore.getState().refresh(root);
      const head = useGitStore.getState().snapshotForPath(root)?.headCommit ?? null;
      const tracked = await useCicdStore.getState().trackPush(root, result.branch, head);
      void useForgeStore.getState().afterPush(root, result.branch, tracked ? null : head);
      return true;
    } catch (error) {
      const failure = errorNotice(error);
      setResult(root, { error: { notice: failure, code: codeOf(error), committed } });
      setNotice(
        committed
          ? notice("error", "gitActions.notice.committedPushFailed", undefined, failure.detail)
          : failure,
      );
      return false;
    }
  }

  return {
    dialog: null,
    drafts: {},
    busyByRoot: {},
    error: null,
    pushResult: null,
    resultRoot: null,

    openCommit: (root, mode = "normal") =>
      set({ dialog: { root, mode }, error: null, pushResult: null, resultRoot: rootKey(root) }),
    closeCommit: () => set({ dialog: null, error: null }),

    setChecked: (root, path, checked) =>
      patchDraft(root, { checked: { ...draftOf(root).checked, [path]: checked } }),

    setAllChecked: (root, paths, checked) =>
      patchDraft(root, {
        checked: {
          ...draftOf(root).checked,
          ...Object.fromEntries(paths.map((p) => [p, checked])),
        },
      }),

    setMessage: (root, message) => patchDraft(root, { message }),

    suggest: async (root, paths) => {
      await guarded(root, "suggest", async () => {
        try {
          const before = draftOf(root).message;
          const threadId = useChatStore.getState().activeThreadId;
          const result = await invokeCmd(CMD.GIT_COMMIT_MESSAGE_SUGGEST, {
            root,
            request: {
              kind: "commit",
              paths,
              target: null,
              modelKey: resolveThreadModelKey(useModelStore.getState(), threadId),
              uiLocale: getLocale(),
            },
          });
          // 起草期间用户又改了信息就不覆盖。
          if (draftOf(root).message === before) patchDraft(root, { message: result.message });
          setResult(root, { error: null });
        } catch (error) {
          setResult(root, {
            error: { notice: errorNotice(error), code: codeOf(error), committed: false },
          });
        }
      });
    },

    commit: async (root, paths, pushAfter) => {
      const mode = get().dialog?.mode ?? "normal";
      const committed = await guarded(root, "commit", async () => {
        try {
          const result = await invokeCmd(CMD.GIT_COMMIT, {
            root,
            request: { paths: mode === "merge" ? [] : paths, message: draftOf(root).message, mode },
          });
          set((s) => {
            const { [rootKey(root)]: _cleared, ...drafts } = s.drafts;
            return { drafts };
          });
          setResult(root, { error: null });
          setNotice(notice("success", "gitActions.notice.committed", { short: result.short }));
          await useGitStore.getState().refresh(root);
          return true;
        } catch (error) {
          setResult(root, {
            error: { notice: errorNotice(error), code: codeOf(error), committed: false },
          });
          return false;
        }
      });
      if (!committed) return;
      if (!pushAfter) {
        closeFor(root);
        return;
      }
      const pushed = await guarded(root, "push", () => doPush(root, {}, true));
      if (pushed) closeFor(root);
    },

    push: async (root, request = {}) =>
      (await guarded(root, "push", () => doPush(root, request, false))) ?? false,

    cancel: async (root) => {
      try {
        await invokeCmd(CMD.GIT_CANCEL, { root });
      } catch (error) {
        setNotice(errorNotice(error));
      }
    },
  };
});

/** 宿主错误码；非宿主错误为 null。 */
export function codeOf(error: unknown): string | null {
  return CommandError.is(error) ? error.code : null;
}
