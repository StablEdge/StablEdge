/**
 * 状态栏「启用版本管理」（§4.6「项目不是仓库」）：项目还不是 Git 仓库时代替分支、同步、提交、推送入口。
 *
 * 只在用户点击时初始化；新建项目时勾选了「初始化 Git 仓库」的，等它成为当前项目后自动执行一次。
 */
import { useEffect } from "react";
import { GitBranchPlus } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { rootKey } from "./gitActionsNotice";
import { useRepoInitStore } from "./repoInitStore";

export function EnableRepoButton({ root }: { root: string }) {
  const { t } = useTranslation("workspace");
  const busy = useRepoInitStore((s) => s.busyKey === rootKey(root));
  const pending = useRepoInitStore((s) => !!s.pendingKeys[rootKey(root)]);

  useEffect(() => {
    const store = useRepoInitStore.getState();
    if (pending && store.takePending(root)) void store.enable(root);
  }, [pending, root]);

  return (
    <button
      type="button"
      data-testid="git-enable-repo"
      disabled={busy}
      onClick={() => void useRepoInitStore.getState().enable(root)}
      title={t("gitActions.enableRepoTitle")}
      className="flex shrink-0 items-center gap-1 rounded px-1 hover:bg-surface-hover hover:text-fg disabled:opacity-60"
    >
      <GitBranchPlus size={12} className="shrink-0" aria-hidden="true" />
      <span>{busy ? t("gitActions.enablingRepo") : t("gitActions.enableRepo")}</span>
    </button>
  );
}
