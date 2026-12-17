/**
 * 状态栏的仓库状态芯片：
 * - `● N`：有未提交改动，点击打开提交弹窗（§4.3）；
 * - `⚠ 合并中 · N` / `有冲突 · N` / 外部 rebase 等：点击打开冲突面板（§4.8.2）。
 * 合并中时不显示 `● N`，提交走冲突面板的「完成合并」。
 */
import { AlertTriangle, Circle } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { MemberGitSnapshot } from "../../stores/gitStore";
import { useGitMergeStore } from "./gitMergeStore";
import { useGitPublishStore } from "./gitPublishStore";

const CHIP = "flex shrink-0 items-center gap-1 rounded px-1 hover:bg-surface-hover hover:text-fg";

export function RepoStateChips({ root, snapshot }: { root: string; snapshot: MemberGitSnapshot }) {
  const { t } = useTranslation("workspace");
  const { operation, conflicts, changes } = snapshot;

  if (operation !== "none") {
    const label =
      operation === "merging"
        ? t("gitActions.state.merging", { count: conflicts.length })
        : operation === "conflicted"
          ? t("gitActions.state.conflicted", { count: conflicts.length })
          : t("gitActions.state.external", {
              op: t(`gitActions.externalOp.${snapshot.externalOp ?? "rebase"}`),
            });
    return (
      <button
        type="button"
        data-testid="git-merge-state"
        onClick={() => useGitMergeStore.getState().openPanel(root)}
        className={`${CHIP} text-warning`}
      >
        <AlertTriangle size={11} aria-hidden="true" />
        <span className="max-w-48 truncate">{label}</span>
      </button>
    );
  }

  if (changes.length === 0) return null;
  return (
    <button
      type="button"
      data-testid="git-commit-open"
      title={t("gitActions.commit.openTitle", { count: changes.length })}
      onClick={() => useGitPublishStore.getState().openCommit(root)}
      className={CHIP}
    >
      <Circle size={7} className="fill-current" aria-hidden="true" />
      <span>{changes.length}</span>
    </button>
  );
}
