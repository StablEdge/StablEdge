/**
 * 状态栏的平台徽标（§4.10.3 / §4.10.5）：当前分支的合并请求（`#12` 或「创建合并请求」）与当前提交的 CI 汇总。
 *
 * 只有远端主机有已连接账号时才显示、才查询；挂载、切换分支 / 提交、窗口获得焦点时各查一次，
 * 推送后的限时轮询由 `forgeStore.afterPush` 负责。点击在系统浏览器里打开平台页面。
 *
 * 项目已对齐 CI/CD（GitHub / GitLab）时 CI 汇总交给 `features/cicd` 的徽标，这里不再查、不再显示；
 * 平台不提供 CI/CD 接口（如 Gitee）时仍在这里显示只读汇总。
 */
import { useEffect } from "react";
import {
  CheckCircle2,
  Clock,
  GitPullRequest,
  GitPullRequestCreate,
  XCircle,
} from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { MemberGitSnapshot } from "../../stores/gitStore";
import { AssistMenu } from "./AssistMenu";
import { type AssistTarget, handToAgent } from "./gitAssist";
import { errorNotice } from "./gitActionsNotice";
import { useGitActionsStore } from "./gitActionsStore";
import { ciKey, hasAccountFor, mrKey, openUrl, useForgeStore } from "./forgeStore";
import { rootKey } from "./gitActionsNotice";
import { useCicdStore } from "../cicd/cicdStore";

const CHIP = "flex shrink-0 items-center gap-1 rounded px-1 hover:bg-surface-hover hover:text-fg";

const CI_VIEW = {
  pending: { icon: Clock, tone: "text-brand" },
  success: { icon: CheckCircle2, tone: "text-success" },
  failure: { icon: XCircle, tone: "text-danger" },
} as const;

export function ForgeBadges({ root, snapshot }: { root: string; snapshot: MemberGitSnapshot }) {
  const { t } = useTranslation("workspace");
  const accounts = useForgeStore((s) => s.accounts);
  const loaded = useForgeStore((s) => s.accountsLoaded);
  const branch = snapshot.branch;
  const commit = snapshot.headCommit;
  const connected = snapshot.hasRemote && hasAccountFor(accounts, snapshot.remotes);
  const mr = useForgeStore((s) => (branch ? s.mrByBranch[mrKey(root, branch)] : undefined));
  const ci = useForgeStore((s) => (commit ? s.ciByCommit[ciKey(root, commit)] : undefined));
  const cicdStatus = useCicdStore((s) => s.projects[rootKey(root)]?.status);
  const ciByCicd = cicdStatus === "ready" || cicdStatus === "account_choice";

  useEffect(() => {
    if (snapshot.hasRemote && !loaded) void useForgeStore.getState().loadAccounts();
  }, [snapshot.hasRemote, loaded]);

  useEffect(() => {
    if (!connected) return;
    const refresh = () => {
      const store = useForgeStore.getState();
      if (branch) void store.findMergeRequest(root, branch);
      if (commit && !ciByCicd) void store.loadCi(root, commit);
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [connected, root, branch, commit, ciByCicd]);

  if (!connected || !branch) return null;

  const ciView = !ciByCicd && ci?.supported && ci.state !== "none" ? CI_VIEW[ci.state] : null;
  const assistCi = (target: AssistTarget) => {
    if (!ci || !commit) return;
    const extra = [ci.webUrl, ...ci.failedRuns].filter((v): v is string => !!v);
    handToAgent(root, { scenario: "ci_failed", detail: null, files: [], extra }, target).catch(
      (error: unknown) => useGitActionsStore.setState({ notice: errorNotice(error) }),
    );
  };

  return (
    <>
      {mr ? (
        <button
          type="button"
          data-testid="forge-mr"
          title={mr.title}
          onClick={() => openUrl(mr.url)}
          className={CHIP}
        >
          <GitPullRequest size={11} aria-hidden="true" />
          <span>{t("gitActions.mr.view", { number: mr.number })}</span>
        </button>
      ) : mr === null && snapshot.tracking?.upstream ? (
        <button
          type="button"
          data-testid="forge-mr-create"
          title={t("gitActions.mr.createTitle")}
          aria-label={t("gitActions.mr.createTitle")}
          onClick={() => useForgeStore.getState().openMrDialog(root, branch)}
          className={CHIP}
        >
          <GitPullRequestCreate size={11} aria-hidden="true" />
        </button>
      ) : null}
      {ciView && ci ? (
        <span className="flex shrink-0 items-center">
          <button
            type="button"
            data-testid="forge-ci"
            title={t(`gitActions.ci.${ci.state}`, { runs: ci.failedRuns.join(", ") })}
            disabled={!ci.webUrl}
            onClick={() => ci.webUrl && openUrl(ci.webUrl)}
            className={`${CHIP} ${ciView.tone}`}
          >
            <ciView.icon size={11} aria-hidden="true" />
            <span>{t("gitActions.ci.label")}</span>
          </button>
          {ci.state === "failure" ? (
            <AssistMenu compact testId="forge-ci-assist" onPick={assistCi} />
          ) : null}
        </span>
      ) : null}
    </>
  );
}
