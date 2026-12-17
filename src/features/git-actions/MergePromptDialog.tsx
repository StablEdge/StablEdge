/**
 * 合并前的两种确认（§4.8.1）：
 * - 工作区有改动：「打开提交面板」或「暂存后合并」（合并结束后在原分支提示恢复），不提供带着改动合并；
 * - 目录里有对话 / 子代理在跑：确认后带 `confirmed = true` 重发。
 */
import { useTranslation } from "react-i18next";
import { AppModal, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import { useGitMergeStore } from "./gitMergeStore";
import { useGitPublishStore } from "./gitPublishStore";

const BTN = "rounded-lg px-3 py-1.5 text-body transition-colors disabled:opacity-50";
const BTN_GHOST = `${BTN} text-fg-muted hover:bg-surface-hover hover:text-fg`;
const BTN_PRIMARY = `${BTN} bg-brand font-medium text-on-accent hover:bg-brand-hover`;

export function MergePromptDialog() {
  const { t } = useTranslation("workspace");
  const dirty = useGitMergeStore((s) => s.dirtyMerge);
  const activity = useGitMergeStore((s) => s.activityRetry);
  const store = useGitMergeStore.getState;

  if (dirty) {
    return (
      <AppModal variant="compact" onClose={() => store().dismissDirtyMerge()}>
        <AppModalHeader
          title={t("gitActions.mergeDirty.title", { branch: dirty.request.branch })}
          description={t("gitActions.mergeDirty.description")}
        />
        <AppModalFooter>
          <button type="button" className={BTN_GHOST} onClick={() => store().dismissDirtyMerge()}>
            {t("gitActions.cancel")}
          </button>
          <button
            type="button"
            className={BTN_GHOST}
            data-testid="git-merge-dirty-commit"
            onClick={() => {
              store().dismissDirtyMerge();
              useGitPublishStore.getState().openCommit(dirty.root);
            }}
          >
            {t("gitActions.mergeDirty.openCommit")}
          </button>
          <button
            type="button"
            className={BTN_PRIMARY}
            data-testid="git-merge-dirty-stash"
            onClick={() => void store().merge(dirty.root, { ...dirty.request, stashFirst: true })}
          >
            {t("gitActions.mergeDirty.stash")}
          </button>
        </AppModalFooter>
      </AppModal>
    );
  }

  if (activity?.kind === "merge") {
    return (
      <AppModal variant="compact" onClose={() => store().dismissActivity()}>
        <AppModalHeader
          title={t("gitActions.mergeActivity.title", { branch: activity.request.branch })}
          description={t("gitActions.activity.description")}
        />
        <AppModalFooter>
          <button type="button" className={BTN_GHOST} onClick={() => store().dismissActivity()}>
            {t("gitActions.cancel")}
          </button>
          <button
            type="button"
            className={BTN_PRIMARY}
            data-testid="git-merge-activity-proceed"
            onClick={() => void store().merge(activity.root, activity.request, true)}
          >
            {t("gitActions.activity.proceed")}
          </button>
        </AppModalFooter>
      </AppModal>
    );
  }
  return null;
}
