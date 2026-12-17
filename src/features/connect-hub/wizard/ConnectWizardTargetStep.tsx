/**
 * 向导第三步「选仓库」：从账号能访问的仓库里选，选完自动检查权限，通过了才能启用。
 *
 * 平台一次只列一页，列表里没有的仓库可以改成手填（`所有者/仓库名`），填完点「检查权限」。
 * 列仓库、检查、保存都是任务同步现有的命令（`useWizardTarget`）。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { IssueSyncVerifyResult } from "../../../generated/commands";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { RingSpinner } from "../../../shared/ui/RingSpinner";
import { ISSUE_SYNC_I18N_PREFIX as SYNC } from "../../issues/sync/constants";
import { syncCodeKey, syncErrorKey } from "../../issues/sync/issueSyncLogic";
import { IssueSyncPickField } from "../../issues/sync/IssueSyncPickField";
import { HUB_I18N_NAMESPACES } from "../connectHubModel";
import { HubButton } from "../ConnectHubParts";
import { useHubList } from "../useHubList";
import { choicesWithTarget } from "./connectWizardModel";
import type { WizardTargetState } from "./useWizardTarget";

const SPINNER_SIZE = 12;

export function ConnectWizardTargetStep({
  state,
  platform,
  login,
  currentTarget,
}: {
  state: WizardTargetState;
  /** 任务同步里的平台标识（取文案用）。 */
  platform: string;
  /** 用的是哪个账号；不知道时为 `null`。 */
  login: string | null;
  /** 现在正在同步的仓库；没有为空串。 */
  currentTarget: string;
}) {
  const { t } = useTranslation(HUB_I18N_NAMESPACES);
  const [manual, setManual] = useState(false);
  const { target, choices, listFailed, verifying, verified, error, saving } = state;

  const listing = choices === null && !listFailed;
  const listed = choices !== null && choices.length > 0;
  // 下拉里选的选完就检查；手填的等用户点按钮。
  const selecting = listed && !manual;
  const chosen = target.trim();
  const replaces = currentTarget !== "" && chosen !== "" && chosen !== currentTarget;

  return (
    <div data-testid="connect-wizard-target" className="space-y-3">
      <p className="text-caption text-fg-muted">{t("connectHub.wizard.target.intro")}</p>
      {listing ? (
        <div className="flex items-center gap-2 text-caption text-fg-subtle" role="status">
          <RingSpinner size={SPINNER_SIZE} /> {t("connectHub.wizard.target.listing")}
        </div>
      ) : (
        <IssueSyncPickField
          testId="connect-wizard-target-field"
          label={t(`pages:${SYNC}.target.${platform}`)}
          value={target}
          onChange={(next) => state.pick(next, selecting)}
          choices={selecting ? choicesWithTarget(choices ?? [], target) : null}
          placeholder={t(`pages:${SYNC}.targetPlaceholder.${platform}`)}
          onLoad={state.relist}
          loadLabel={t("connectHub.wizard.target.relist")}
          busy={saving}
        />
      )}
      {!listing && !listed ? (
        <p data-testid="connect-wizard-target-manual-hint" className="text-caption text-fg-subtle">
          {t(listFailed ? "connectHub.wizard.target.listFailed" : "connectHub.wizard.target.empty")}
        </p>
      ) : null}
      {!listing ? (
        <div className="flex flex-wrap items-center gap-2">
          {!selecting ? (
            <HubButton
              testId="connect-wizard-target-check"
              disabled={chosen === "" || verifying || saving}
              onClick={state.verify}
            >
              {t("connectHub.wizard.target.check")}
            </HubButton>
          ) : null}
          {listed ? (
            <HubButton
              link
              testId="connect-wizard-target-mode"
              onClick={() => setManual((value) => !value)}
            >
              {t(manual ? "connectHub.wizard.target.fromList" : "connectHub.wizard.target.manual")}
            </HubButton>
          ) : null}
        </div>
      ) : null}

      {verifying ? (
        <div className="flex items-center gap-2 text-caption text-fg-subtle" role="status">
          <RingSpinner size={SPINNER_SIZE} /> {t("connectHub.wizard.target.checking")}
        </div>
      ) : null}
      {verified ? <VerifyOutcome result={verified} repo={chosen} login={login} /> : null}
      {error !== null ? (
        <InlineAlert tone="danger" role="alert">
          <span data-testid="connect-wizard-target-error">{t(`pages:${syncErrorKey(error)}`)}</span>
        </InlineAlert>
      ) : null}
      {replaces ? (
        <p data-testid="connect-wizard-target-replaces" className="text-caption text-fg-subtle">
          {t("connectHub.wizard.target.replaces", { current: currentTarget })}
        </p>
      ) : null}
    </div>
  );
}

function VerifyOutcome({
  result,
  repo,
  login,
}: {
  result: IssueSyncVerifyResult;
  repo: string;
  login: string | null;
}) {
  const { t } = useTranslation(HUB_I18N_NAMESPACES);
  const list = useHubList();
  if (result.ok) {
    return (
      <InlineAlert tone="success">
        <span data-testid="connect-wizard-target-ok">
          {login
            ? t("connectHub.wizard.target.ok", { login, repo })
            : t("connectHub.wizard.target.okBare", { repo })}
        </span>
      </InlineAlert>
    );
  }
  return (
    <InlineAlert tone="danger" role="alert">
      <span data-testid="connect-wizard-target-failed">
        {t(`pages:${syncCodeKey(result.errorCode)}`)}
        {result.missingPermissions.length > 0 ? (
          <span className="ml-1">
            {t(`pages:${SYNC}.verify.missing`)}
            <code className="ml-1">{list(result.missingPermissions)}</code>
          </span>
        ) : null}
      </span>
    </InlineAlert>
  );
}
