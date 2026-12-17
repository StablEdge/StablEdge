/**
 * 输入框上方的工作树提示条：这条对话在独立工作树里时显示分支与「结束工作树」；
 * 结束后显示改动落在哪个分支，用户关掉为止。
 *
 * 绑定在用户分支工作树上的对话（状态栏「在新工作树中打开」）只提供「移出工作树」：宿主绝不替用户
 * 提交，目录和分支都留着，关闭工作树在分支面板里做。
 */
import { useEffect, useState } from "react";
import { GitBranch, Loader2, X } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { useChatStore } from "../../stores/chatStore";
import { resolveThreadDisplayTitle } from "../../stores/chatActions/threadTitle";
import { useThreadWorktreeStore } from "./threadWorktreeStore";

const CONFIRM_WINDOW_MS = 4_000;
const BAR_CLASS =
  "mb-2 flex items-center gap-2 rounded-lg border border-success-border bg-success-soft px-2.5 py-1.5 text-caption text-fg-secondary";

export function ThreadWorktreeBar({ threadId }: { threadId?: string | null }) {
  const { t } = useTranslation("chat");
  const { t: tw } = useTranslation("workspace");
  const info = useThreadWorktreeStore((s) => (threadId ? s.byThread[threadId] : undefined));
  const finished = useThreadWorktreeStore((s) =>
    threadId ? s.finishedByThread[threadId] : undefined,
  );
  const error = useThreadWorktreeStore((s) =>
    threadId ? s.finishErrorByThread[threadId] : undefined,
  );
  const streaming = useChatStore((s) => Boolean(threadId && s.streamingByThread[threadId]));
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!confirming) return;
    const timer = setTimeout(() => setConfirming(false), CONFIRM_WINDOW_MS);
    return () => clearTimeout(timer);
  }, [confirming]);

  if (!threadId) return null;

  if (info?.userBranch) {
    const onUnbind = async () => {
      setBusy(true);
      try {
        await invokeCmd(CMD.GIT_WORKTREE_UNBIND_THREAD, {
          root: info.originRoot,
          threadId,
          confirmed: false,
        });
        await useThreadWorktreeStore.getState().refresh();
      } catch (unbindError) {
        logger.warn(`[worktree] 移出分支工作树失败 thread=${threadId}:`, unbindError);
      } finally {
        setBusy(false);
      }
    };
    return (
      <div data-testid="thread-worktree-bar" className={BAR_CLASS}>
        <GitBranch size={12} className="shrink-0 text-success" />
        <span className="min-w-0 flex-1 truncate" title={info.projectRoot}>
          {tw("gitActions.threadInWorktree", { branch: info.branch })}
        </span>
        <button
          type="button"
          data-testid="thread-worktree-unbind"
          onClick={() => void onUnbind()}
          disabled={busy || streaming}
          title={streaming ? t("worktree.finishBlockedStreaming") : tw("gitActions.unbindHint")}
          className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-micro transition-colors enabled:hover:bg-surface-hover enabled:hover:text-fg disabled:opacity-50"
        >
          {busy ? <Loader2 size={10} className="animate-spin" /> : null}
          {tw("gitActions.unbind")}
        </button>
      </div>
    );
  }

  if (info) {
    const onFinish = async () => {
      if (!confirming) {
        setConfirming(true);
        return;
      }
      setConfirming(false);
      setBusy(true);
      const title = useChatStore.getState().threads.find((thread) => thread.id === threadId)?.title;
      await useThreadWorktreeStore
        .getState()
        .finish(threadId, `stabledge: ${resolveThreadDisplayTitle(title ?? "")}`);
      setBusy(false);
    };
    return (
      <div data-testid="thread-worktree-bar" className={BAR_CLASS}>
        <GitBranch size={12} className="shrink-0 text-success" />
        <span className="min-w-0 flex-1 truncate" title={info.projectRoot}>
          {t("worktree.active", { branch: info.branch })}
        </span>
        {error ? <span className="shrink-0 truncate text-danger">{error}</span> : null}
        <button
          type="button"
          data-testid="thread-worktree-finish"
          onClick={() => void onFinish()}
          disabled={busy || streaming}
          title={streaming ? t("worktree.finishBlockedStreaming") : t("worktree.finishHint")}
          className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-micro transition-colors enabled:hover:bg-surface-hover enabled:hover:text-fg disabled:opacity-50"
        >
          {busy ? <Loader2 size={10} className="animate-spin" /> : null}
          {confirming ? t("worktree.finishConfirm") : t("worktree.finish")}
        </button>
      </div>
    );
  }

  if (!finished) return null;
  return (
    <div data-testid="thread-worktree-finished" className={BAR_CLASS}>
      <GitBranch size={12} className="shrink-0 text-fg-subtle" />
      <span className="min-w-0 flex-1 truncate" title={finished.diffStat || undefined}>
        {finished.changed
          ? t("worktree.finished", { branch: finished.branch, count: finished.commits })
          : t("worktree.finishedClean")}
      </span>
      <button
        type="button"
        onClick={() => useThreadWorktreeStore.getState().dismissFinished(threadId)}
        className="shrink-0 text-fg-subtle hover:text-fg"
        aria-label={t("worktree.dismiss")}
        title={t("worktree.dismiss")}
      >
        <X size={11} />
      </button>
    </div>
  );
}
