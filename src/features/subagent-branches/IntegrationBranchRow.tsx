import { useTranslation } from "react-i18next";
import type { BranchView } from "../../generated/commands";
import { DOCK_BUTTON, DOCK_LIST_ROW } from "../chat/composerDock";
import type { IntegrationApplyApi, IntegrationApplyState } from "./useIntegrationApply";
import { repoName } from "./integrationDiffStat";

export interface IntegrationActionsProps {
  integration: BranchView;
  status: IntegrationApplyState;
  isStreaming: boolean;
  api: IntegrationApplyApi;
}

/** 一个仓库的操作：「应用到工作区」，以及仓库换了分支 / 已不存在时的确认或选目录。 */
export function IntegrationActions({
  integration,
  status,
  isStreaming,
  api,
}: IntegrationActionsProps) {
  const { t } = useTranslation("chat");
  const disabled = status.busy || isStreaming;
  const followup = status.followup;
  return (
    <span
      className="flex shrink-0 items-center gap-1"
      title={isStreaming ? t("changes.lockedWhileStreaming") : undefined}
    >
      {followup?.kind === "override" && (
        <button
          type="button"
          data-testid="integration-apply-override"
          disabled={disabled}
          onClick={() => void api.apply(integration, { targetBranchOverride: true })}
          className={DOCK_BUTTON.secondary}
        >
          {t("integration.applyToCurrent", { branch: followup.branch })}
        </button>
      )}
      {followup?.kind === "pickRoot" && (
        <button
          type="button"
          data-testid="integration-pick-root"
          disabled={disabled}
          onClick={() => void api.pickRoot(integration)}
          className={DOCK_BUTTON.secondary}
        >
          {t("integration.pickRoot")}
        </button>
      )}
      <button
        type="button"
        data-testid="integration-apply"
        disabled={disabled || Boolean(integration.pending_merge) || integration.commits === 0}
        onClick={() => void api.apply(integration)}
        className={DOCK_BUTTON.primary}
      >
        {t("integration.apply")}
      </button>
    </span>
  );
}

export interface IntegrationBranchRowProps {
  integration: BranchView;
  status: IntegrationApplyState;
  /** 多仓库时行首标出仓库目录名，并带上本仓库的操作。 */
  showRepo: boolean;
  isStreaming: boolean;
  api: IntegrationApplyApi;
}

/**
 * 集成分支泡泡里一个仓库的明细：提交数、待合并提示、diff 统计和上次应用的结果。
 * 单仓库时操作已在胶囊 / 泡泡表头，这里只列明细。
 */
export function IntegrationBranchRow({
  integration,
  status,
  showRepo,
  isStreaming,
  api,
}: IntegrationBranchRowProps) {
  const { t } = useTranslation("chat");
  const pending = integration.pending_merge;
  return (
    <li data-testid="integration-branch">
      <div className={DOCK_LIST_ROW}>
        {showRepo && (
          <span
            data-testid="integration-repo"
            title={integration.base_root}
            className="shrink-0 font-mono text-micro text-fg-muted"
          >
            {repoName(integration.base_root)}
          </span>
        )}
        <span className="min-w-0 truncate text-fg-secondary">
          {t("integration.title", { commits: integration.commits })}
        </span>
        {pending && (
          <span className="shrink-0 text-micro text-warning">
            {t("integration.pending", { name: pending })}
          </span>
        )}
        {showRepo && (
          <span className="ml-auto">
            <IntegrationActions
              integration={integration}
              status={status}
              isStreaming={isStreaming}
              api={api}
            />
          </span>
        )}
      </div>
      {integration.diff_stat && (
        <p className="truncate px-1.5 pb-1 font-mono text-micro text-fg-subtle">
          {integration.diff_stat}
        </p>
      )}
      {status.message && <p className="px-1.5 pb-1 text-caption text-fg-muted">{status.message}</p>}
    </li>
  );
}
