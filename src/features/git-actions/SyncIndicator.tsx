/**
 * 状态栏的同步状态（§4.2）：`↑领先 ↓落后`、无上游时「未发布」、手动获取远端（⟳）。
 *
 * 点击领先 / 落后：只落后 → 快进拉取；分叉 → 确认后合并拉取（不默认 rebase）；只领先 → 推送（§4.4）。
 * 没有上游时显示「发布分支」（`push -u`）。不做后台定时 fetch。
 */
import { RefreshCw } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { MemberGitSnapshot } from "../../stores/gitStore";
import { rootKey, useGitActionsStore } from "./gitActionsStore";
import { useGitPublishStore } from "./gitPublishStore";

const CHIP = "flex shrink-0 items-center gap-1 rounded px-1 disabled:opacity-60";

export function SyncIndicator({ root, snapshot }: { root: string; snapshot: MemberGitSnapshot }) {
  const { t } = useTranslation("workspace");
  const actionBusy = useGitActionsStore((s) => s.busyByRoot[rootKey(root)]);
  const publishBusy = useGitPublishStore((s) => s.busyByRoot[rootKey(root)]);
  const busy = actionBusy ?? publishBusy;
  const push = () => void useGitPublishStore.getState().push(root);
  const tracking = snapshot.tracking;
  if (!tracking || (!tracking.upstream && !snapshot.hasRemote)) return null;

  const fetchButton = snapshot.hasRemote ? (
    <button
      type="button"
      data-testid="git-fetch"
      disabled={!!busy}
      onClick={() => void useGitActionsStore.getState().fetch(root)}
      title={t("gitActions.fetchTitle")}
      aria-label={t("gitActions.fetchTitle")}
      className={`${CHIP} hover:bg-surface-hover hover:text-fg`}
    >
      <RefreshCw size={11} className={busy === "fetch" ? "animate-spin" : undefined} />
    </button>
  ) : null;

  if (!tracking.upstream) {
    return (
      <>
        {snapshot.hasRemote && snapshot.branch ? (
          <button
            type="button"
            data-testid="git-publish"
            disabled={!!busy}
            onClick={push}
            title={t("gitActions.publishTitle")}
            className={`${CHIP} enabled:hover:bg-surface-hover enabled:hover:text-fg`}
          >
            {t("gitActions.publish")}
          </button>
        ) : (
          <span className="shrink-0" title={t("gitActions.unpublishedTitle")}>
            {t("gitActions.unpublished")}
          </span>
        )}
        {fetchButton}
      </>
    );
  }

  if (tracking.upstream_gone) {
    return (
      <>
        <span className="shrink-0 text-warning" title={tracking.upstream}>
          {t("gitActions.upstreamGone")}
        </span>
        {fetchButton}
      </>
    );
  }

  const { ahead, behind } = tracking;
  const onClick = () => {
    const store = useGitActionsStore.getState();
    if (behind > 0 && ahead > 0) store.setDiverged(root);
    else if (behind > 0) void store.pull(root, "ff_only");
    else if (ahead > 0) push();
  };
  const title =
    behind > 0 && ahead > 0
      ? t("gitActions.divergedTitle", { upstream: tracking.upstream })
      : behind > 0
        ? t("gitActions.pullTitle", { upstream: tracking.upstream })
        : ahead > 0
          ? t("gitActions.pushTitle", { upstream: tracking.upstream })
          : t("gitActions.syncedTitle", { upstream: tracking.upstream });

  return (
    <>
      <button
        type="button"
        data-testid="git-sync"
        disabled={!!busy || (behind === 0 && ahead === 0)}
        onClick={onClick}
        title={title}
        className={`${CHIP} enabled:hover:bg-surface-hover enabled:hover:text-fg`}
      >
        <span>↑{ahead}</span>
        <span>↓{behind}</span>
      </button>
      {fetchButton}
    </>
  );
}
