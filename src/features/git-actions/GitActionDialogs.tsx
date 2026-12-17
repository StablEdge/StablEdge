/**
 * 状态栏 Git 操作的确认弹窗：有改动时怎么切换、目录里有对话 / 子代理在跑时的二次确认、
 * 本地与远端分叉时的合并确认、切回原分支时恢复自动暂存。
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import type { WorkspaceActivityItem } from "../../generated/commands";
import { useChatStore } from "../../stores/chatStore";
import { resolveThreadDisplayTitle } from "../../stores/chatActions/threadTitle";
import { useGitActionsStore } from "./gitActionsStore";

const BTN = "rounded-lg px-3 py-1.5 text-body transition-colors disabled:opacity-50";
const BTN_GHOST = `${BTN} text-fg-muted hover:bg-surface-hover hover:text-fg`;
const BTN_OUTLINE = `${BTN} border border-line text-fg hover:bg-surface-hover`;
const BTN_PRIMARY = `${BTN} bg-brand font-medium text-on-accent hover:bg-brand-hover`;
const BTN_DANGER = `${BTN} bg-danger font-medium text-on-danger hover:opacity-90`;

function Dialog({
  title,
  description,
  onClose,
  children,
  footer,
}: {
  title: ReactNode;
  description?: ReactNode;
  onClose: () => void;
  children?: ReactNode;
  footer: ReactNode;
}) {
  return (
    <AppModal variant="compact" onClose={onClose}>
      <AppModalHeader title={title} description={description} />
      {children ? <AppModalBody>{children}</AppModalBody> : null}
      <AppModalFooter>{footer}</AppModalFooter>
    </AppModal>
  );
}

function ActivityList({ items }: { items: WorkspaceActivityItem[] }) {
  const { t } = useTranslation("workspace");
  const threads = useChatStore((s) => s.threads);
  if (items.length === 0) {
    return <p className="text-caption text-fg-muted">{t("gitActions.activity.unknown")}</p>;
  }
  return (
    <ul className="space-y-1 text-caption text-fg-secondary" data-testid="git-activity-list">
      {items.map((item) => {
        const title = threads.find((thread) => thread.id === item.threadId)?.title;
        const name = title ? resolveThreadDisplayTitle(title) : item.threadId;
        return (
          <li key={`${item.kind}:${item.threadId}:${item.scopeId ?? ""}`} className="truncate">
            {item.kind === "subagent"
              ? t("gitActions.activity.subagent", { name, scope: item.scopeId ?? "" })
              : t("gitActions.activity.conversation", { name })}
          </li>
        );
      })}
    </ul>
  );
}

export function GitActionDialogs() {
  const { t } = useTranslation("workspace");
  const dirty = useGitActionsStore((s) => s.dirtyPrompt);
  const activity = useGitActionsStore((s) => s.activityConfirm);
  const divergedRoot = useGitActionsStore((s) => s.divergedRoot);
  const restore = useGitActionsStore((s) => s.restorePrompt);
  const store = useGitActionsStore.getState;

  if (activity) {
    const proceed = () => {
      store().dismissActivity();
      void activity.proceed();
    };
    const worktree = activity.worktree;
    return (
      <Dialog
        title={t(`gitActions.activity.title.${activity.action}`)}
        description={t("gitActions.activity.description")}
        onClose={() => store().dismissActivity()}
        footer={
          <>
            <button type="button" className={BTN_GHOST} onClick={() => store().dismissActivity()}>
              {t("gitActions.cancel")}
            </button>
            <button
              type="button"
              className={worktree ? BTN_OUTLINE : BTN_DANGER}
              data-testid="git-activity-proceed"
              onClick={proceed}
            >
              {t("gitActions.activity.proceed")}
            </button>
            {worktree ? (
              <button
                type="button"
                className={BTN_PRIMARY}
                data-testid="git-activity-worktree"
                onClick={() => void store().openInWorktree(worktree.originRoot, worktree.request)}
              >
                {t("gitActions.openInWorktreeRecommended")}
              </button>
            ) : null}
          </>
        }
      >
        <ActivityList items={activity.items} />
      </Dialog>
    );
  }

  if (dirty) {
    const run = (strategy: "carry" | "stash") =>
      void store().switchBranch(dirty.root, dirty.originRoot, {
        ...dirty.target,
        dirtyStrategy: strategy,
      });
    return (
      <Dialog
        title={t("gitActions.dirty.title", { branch: dirty.target.branch })}
        description={t("gitActions.dirty.description")}
        onClose={() => store().dismissDirty()}
        footer={
          <>
            <button type="button" className={BTN_GHOST} onClick={() => store().dismissDirty()}>
              {t("gitActions.cancel")}
            </button>
            <button
              type="button"
              className={BTN_OUTLINE}
              data-testid="git-dirty-carry"
              onClick={() => run("carry")}
            >
              {t("gitActions.dirty.carry")}
            </button>
            <button
              type="button"
              className={BTN_PRIMARY}
              data-testid="git-dirty-stash"
              onClick={() => run("stash")}
            >
              {t("gitActions.dirty.stash")}
            </button>
          </>
        }
      />
    );
  }

  if (divergedRoot) {
    return (
      <Dialog
        title={t("gitActions.diverged.title")}
        description={t("gitActions.diverged.description")}
        onClose={() => store().setDiverged(null)}
        footer={
          <>
            <button type="button" className={BTN_GHOST} onClick={() => store().setDiverged(null)}>
              {t("gitActions.cancel")}
            </button>
            <button
              type="button"
              className={BTN_PRIMARY}
              onClick={() => {
                store().setDiverged(null);
                void store().pull(divergedRoot, "merge");
              }}
            >
              {t("gitActions.diverged.merge")}
            </button>
          </>
        }
      />
    );
  }

  if (restore) {
    return (
      <Dialog
        title={t("gitActions.restore.title")}
        description={t("gitActions.restore.description", { branch: restore.entry.branch })}
        onClose={() => store().dismissRestore()}
        footer={
          <>
            <button type="button" className={BTN_GHOST} onClick={() => store().dismissRestore()}>
              {t("gitActions.restore.later")}
            </button>
            <button
              type="button"
              className={BTN_PRIMARY}
              data-testid="git-restore-confirm"
              onClick={() => void store().restoreStash(restore.root, restore.entry.commit)}
            >
              {t("gitActions.restore.confirm")}
            </button>
          </>
        }
      />
    );
  }

  return null;
}
