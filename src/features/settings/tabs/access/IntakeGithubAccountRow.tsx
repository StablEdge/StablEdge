/**
 * 接单设置里「使用哪个 GitHub 账号」一行：代码托管里有多个 github.com 账号时才出现。
 * 选的是任务侧共用的账号（任务同步、派任务进来、回写同一个身份），跟着表单一起保存。
 * 没指定时第一项写明宿主现在实际用的是谁，免得用户以为还没生效。
 */
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useForgeStore } from "../../../git-actions/forgeStore";
import {
  INTAKE_SETTINGS_I18N_NS,
  INTAKE_SETTINGS_I18N_PREFIX,
} from "../../../issues/intake/constants";
import { SettingsSelectRow, type SettingsOption } from "../../ui/SettingsRows";
import {
  effectiveAccount,
  githubTaskAccounts,
  needsAccountChoice,
  pinnedIn,
  UNPINNED_ACCOUNT_KEY,
} from "./githubTaskAccount";

const P = INTAKE_SETTINGS_I18N_PREFIX;

export function IntakeGithubAccountRow({
  value,
  onChange,
}: {
  /** 表单里指定的账号 `key`；空串 = 没指定。 */
  value: string;
  onChange: (accountKey: string) => void;
}) {
  const { t } = useTranslation(INTAKE_SETTINGS_I18N_NS);
  const accounts = useForgeStore((state) => state.accounts);
  useEffect(() => {
    void useForgeStore.getState().loadAccounts();
  }, []);

  const candidates = githubTaskAccounts(accounts);
  if (!needsAccountChoice(candidates)) return null;
  const selected = pinnedIn(candidates, value);
  const options: Array<SettingsOption<string>> = candidates.map((account) => ({
    value: account.key,
    label: account.login,
  }));
  if (selected === UNPINNED_ACCOUNT_KEY) {
    options.unshift({
      value: UNPINNED_ACCOUNT_KEY,
      label: t(`${P}.githubAccountUnpinned`, {
        login: effectiveAccount(candidates, value)?.login ?? "",
      }),
    });
  }

  return (
    <SettingsSelectRow<string>
      title={t(`${P}.githubAccount`)}
      description={t(`${P}.githubAccountDesc`)}
      value={selected}
      options={options}
      onChange={onChange}
    />
  );
}
