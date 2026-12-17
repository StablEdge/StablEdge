import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { GitBranch, GitMerge, Loader2, Trash2, FileDiff } from "../../shared/ui/icons";
import type { BranchDiff } from "../../generated/commands";
import type { WorkerInfo } from "../../entities/chat/types";
import { invokeCmd } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { StatusTag } from "../../shared/ui/StatusTag";
import { branchesFor, useSubagentBranchStore } from "./subagentBranchStore";
import {
  BRANCH_DIFF_MAX_HEIGHT_CLASS,
  BRANCH_KIND_INTEGRATION,
  BRANCH_STATE_APPLIED,
  BRANCH_STATE_MERGED,
  SLOT_STATE_BUSY,
} from "./constants";

const ACTION_ICON_SIZE = 10;
const ACTION_BUTTON_CLASS =
  "inline-flex shrink-0 items-center gap-1 rounded-chat-tag px-1.5 py-0.5 text-micro transition-colors enabled:hover:bg-chat-hover enabled:hover:text-fg-secondary disabled:cursor-default disabled:opacity-50";

type Busy = "diff" | "merge" | "discard" | null;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 子代理卡片上的分支行：分支名、提交数，以及「查看差异 / 合进集成分支 / 丢弃」。
 * 与主 Agent 的 `branch_diff / branch_merge / branch_delete` 走同一套宿主逻辑；
 * 子代理还在这条分支上跑时不许合并或丢弃。
 */
export function WorkerBranchActions({ worker }: { worker: WorkerInfo }) {
  const { t } = useTranslation("chat");
  const threadId = worker.parentThreadId ?? null;
  const name = worker.branch ?? "";
  const view = useSubagentBranchStore((state) =>
    branchesFor(state, threadId).find((branch) => branch.name === name),
  );
  const [busy, setBusy] = useState<Busy>(null);
  const [diff, setDiff] = useState<BranchDiff | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (threadId && name) useSubagentBranchStore.getState().scheduleRefresh(threadId);
  }, [threadId, name, worker.status]);

  if (!threadId || !name) return null;
  // 列表里没有了：已丢弃，或对话删除时一并清理。
  if (!view) {
    return (
      <div data-testid="worker-branch" className="ml-5 text-micro text-fg-subtle">
        <GitBranch size={ACTION_ICON_SIZE} className="mr-1 inline" />
        {t("branch.gone", { name })}
      </div>
    );
  }
  const running = view.slot_state === SLOT_STATE_BUSY;
  const settled = view.state === BRANCH_STATE_MERGED || view.state === BRANCH_STATE_APPLIED;
  const locked = busy !== null || running;
  // 派去解决冲突的子代理在集成分支上工作：它没有「合进集成分支」，应用在集成分支卡片上。
  const mergeable = !settled && view.kind !== BRANCH_KIND_INTEGRATION;

  const run = async (kind: Exclude<Busy, null>, action: () => Promise<void>) => {
    setBusy(kind);
    setMessage(null);
    try {
      await action();
    } catch (e) {
      setMessage(t("branch.actionFailed", { message: errorText(e) }));
    } finally {
      setBusy(null);
    }
  };

  const toggleDiff = () => {
    if (diff) {
      setDiff(null);
      return;
    }
    void run("diff", async () => {
      setDiff(await invokeCmd(CMD.SUBAGENT_BRANCH_DIFF, { threadId, name }));
    });
  };
  const merge = () =>
    void run("merge", async () => {
      const outcome = await useSubagentBranchStore.getState().merge(threadId, name);
      setMessage(
        outcome.status === "merged"
          ? t("branch.merged", { commits: outcome.commits })
          : t("branch.mergeConflict", { files: outcome.conflict_files.join(", ") }),
      );
    });
  const discard = () => {
    if (!confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    setConfirmDiscard(false);
    void run("discard", () => useSubagentBranchStore.getState().discard(threadId, name));
  };

  return (
    <div data-testid="worker-branch" className="ml-5 text-micro text-fg-subtle">
      <div className="flex min-w-0 items-center gap-1.5">
        <GitBranch size={ACTION_ICON_SIZE} className="shrink-0" />
        <span className="min-w-0 truncate font-mono" title={view.branch}>
          {name}
        </span>
        <span className="shrink-0">{t("branch.commits", { count: view.commits })}</span>
        {settled && <StatusTag tone="ok">{t(`branch.state.${view.state}`)}</StatusTag>}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="branch-diff"
            disabled={busy !== null}
            onClick={toggleDiff}
            className={ACTION_BUTTON_CLASS}
          >
            {busy === "diff" ? (
              <Loader2 size={ACTION_ICON_SIZE} className="animate-spin" />
            ) : (
              <FileDiff size={ACTION_ICON_SIZE} />
            )}
            {diff ? t("branch.hideDiff") : t("branch.viewDiff")}
          </button>
          {mergeable && (
            <button
              type="button"
              data-testid="branch-merge"
              disabled={locked || view.commits === 0}
              onClick={merge}
              title={running ? t("branch.lockedRunning") : t("branch.mergeTitle")}
              className={ACTION_BUTTON_CLASS}
            >
              {busy === "merge" ? (
                <Loader2 size={ACTION_ICON_SIZE} className="animate-spin" />
              ) : (
                <GitMerge size={ACTION_ICON_SIZE} />
              )}
              {t("branch.merge")}
            </button>
          )}
          <button
            type="button"
            data-testid="branch-discard"
            disabled={locked}
            onClick={discard}
            onBlur={() => setConfirmDiscard(false)}
            title={running ? t("branch.lockedRunning") : t("branch.discardTitle")}
            className={`${ACTION_BUTTON_CLASS} enabled:hover:text-danger ${
              confirmDiscard ? "text-danger" : ""
            }`}
          >
            {busy === "discard" ? (
              <Loader2 size={ACTION_ICON_SIZE} className="animate-spin" />
            ) : (
              <Trash2 size={ACTION_ICON_SIZE} />
            )}
            {confirmDiscard ? t("branch.discardConfirm") : t("branch.discard")}
          </button>
        </span>
      </div>
      {message && <p className="mt-0.5 text-fg-muted">{message}</p>}
      {diff && (
        <pre
          data-testid="branch-diff-patch"
          className={`${BRANCH_DIFF_MAX_HEIGHT_CLASS} mt-0.5 overflow-auto whitespace-pre rounded-chat-control bg-chat-inset p-2 font-mono text-micro text-fg-muted`}
        >
          {diff.patch || t("branch.emptyDiff")}
          {diff.truncated ? `\n${t("branch.diffTruncated")}` : ""}
        </pre>
      )}
    </div>
  );
}
