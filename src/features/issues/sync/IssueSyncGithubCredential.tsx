/**
 * GitHub 卡片里的凭据区：任务同步只认代码托管账号，这里显示宿主实际会用哪个账号，不填令牌。
 * 已在用代码托管账号时按钮是「管理账号」，去「代码托管账号」页；还没用上时是「去连接」，打开连接向导
 *（登录 → 选仓库）。
 */
import { useTranslation } from "react-i18next";
import type { IssueSyncPlatformInfo } from "../../../generated/commands";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { openConnectWizard } from "../../connect-hub/wizard/connectWizardStore";
import { openForgeAccountsSettings } from "../../settings/tabs/access/forgeAccountNav";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../../settings/ui/settingsStyles";
import { ISSUE_I18N_NS } from "../constants";
import { ISSUE_SYNC_PLATFORM } from "./constants";
import {
  GITHUB_SYNC_CREDENTIAL,
  githubCredentialHint,
  githubCredentialLabel,
  githubForgeActionKey,
  githubSyncCredential,
} from "./githubSyncCredential";
import { IssueSyncGithubAccount } from "./IssueSyncGithubAccount";

/** 还没用上代码托管账号：用连接向导连，连好接着选仓库。 */
function connectGithub(): void {
  openConnectWizard({ platform: ISSUE_SYNC_PLATFORM.GITHUB, capability: "issue_sync" });
}

export function IssueSyncGithubCredential({ info }: { info: IssueSyncPlatformInfo }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const credential = githubSyncCredential(info);
  if (!credential) return null;
  const label = githubCredentialLabel(credential);
  const hint = githubCredentialHint(credential);
  const forge = credential.state === GITHUB_SYNC_CREDENTIAL.FORGE;

  return (
    <div
      data-testid="issue-sync-github-credential"
      data-state={credential.state}
      className="space-y-2"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div data-testid="issue-sync-github-identity" className="text-body text-fg">
            {t(label.key, label.params)}
          </div>
          {hint && !hint.warn ? (
            <div data-testid="issue-sync-github-hint" className="text-caption text-fg-subtle">
              {t(hint.key)}
            </div>
          ) : null}
        </div>
        <button
          type="button"
          data-testid="issue-sync-open-forge"
          onClick={forge ? openForgeAccountsSettings : connectGithub}
          className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
        >
          {t(githubForgeActionKey(credential))}
        </button>
      </div>
      {hint?.warn ? (
        <InlineAlert tone="warning">
          <span data-testid="issue-sync-github-hint">{t(hint.key)}</span>
        </InlineAlert>
      ) : null}
      <IssueSyncGithubAccount />
    </div>
  );
}
