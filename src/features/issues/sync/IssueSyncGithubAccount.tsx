/**
 * GitHub 卡片里的「使用哪个账号」：代码托管里有多个 github.com 账号时才出现。
 *
 * 任务同步、派任务进来、回写在宿主里共用一个身份，指定的账号只存一份（接单设置的
 * `github.accountKey`，见 `githubTaskAccount.ts`）。这里选了就直接保存：保存前重读一次设置，
 * 只改这一个字段，免得拿旧快照盖掉别处刚改的内容；存完刷新平台状态，上面的身份行跟着变。
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { logger } from "../../../platform/log";
import { FIELD_TEXT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { useForgeStore } from "../../git-actions/forgeStore";
import {
  effectiveAccount,
  githubTaskAccounts,
  needsAccountChoice,
  pinnedAccountKey,
  pinnedIn,
  UNPINNED_ACCOUNT_KEY,
  withPinnedAccount,
} from "../../settings/tabs/access/githubTaskAccount";
import { ISSUE_I18N_NS } from "../constants";
import { useIntakeStore } from "../intake/intakeStore";
import { issueErrorDetail } from "../issueLogic";
import { ISSUE_SYNC_I18N_PREFIX } from "./constants";
import { useIssueSyncStore } from "./issueSyncStore";

const P = `${ISSUE_SYNC_I18N_PREFIX}.credentials.github.account`;

/** 重读设置后只改指定的账号并保存，再刷新任务同步的平台状态。 */
async function saveTaskAccount(accountKey: string): Promise<void> {
  const intake = useIntakeStore.getState();
  await intake.loadSettings();
  const settings = useIntakeStore.getState().view?.settings;
  if (!settings) return;
  await intake.saveSettings(withPinnedAccount(settings, accountKey));
  await useIssueSyncStore.getState().refresh();
}

export function IssueSyncGithubAccount() {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const accounts = useForgeStore((state) => state.accounts);
  const settings = useIntakeStore((state) => state.view?.settings ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    void useForgeStore.getState().loadAccounts();
    useIntakeStore
      .getState()
      .loadSettings()
      .catch((e: unknown) => logger.warn("[issue-sync] 读取指定的 GitHub 账号失败:", e));
  }, []);

  const candidates = githubTaskAccounts(accounts);
  if (!settings || !needsAccountChoice(candidates)) return null;
  const pinned = pinnedAccountKey(settings.github);
  const selected = pinnedIn(candidates, pinned);

  const change = async (accountKey: string) => {
    if (accountKey === UNPINNED_ACCOUNT_KEY || accountKey === selected) return;
    setBusy(true);
    setError(null);
    try {
      await saveTaskAccount(accountKey);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="issue-sync-github-account" className="space-y-1">
      <label className="block space-y-1">
        <span className="text-caption text-fg-subtle">{t(`${P}.label`)}</span>
        <select
          data-testid="issue-sync-github-account-select"
          value={selected}
          disabled={busy}
          onChange={(e) => void change(e.target.value)}
          className={FIELD_TEXT_INPUT_CLASS}
        >
          {selected === UNPINNED_ACCOUNT_KEY ? (
            <option value={UNPINNED_ACCOUNT_KEY}>
              {t(`${P}.unpinned`, { login: effectiveAccount(candidates, pinned)?.login ?? "" })}
            </option>
          ) : null}
          {candidates.map((account) => (
            <option key={account.key} value={account.key}>
              {account.login}
            </option>
          ))}
        </select>
      </label>
      <div className="text-caption text-fg-subtle">{t(`${P}.hint`)}</div>
      {error !== null ? (
        <InlineAlert tone="danger" role="alert">
          <span data-testid="issue-sync-github-account-error">
            {t(`${P}.saveFailed`, { detail: issueErrorDetail(error) })}
          </span>
        </InlineAlert>
      ) : null}
    </div>
  );
}
