import { useTranslation } from "react-i18next";
import type { ForgePlatform } from "../../../../generated/commands";
import { RingSpinner } from "../../../../shared/ui/RingSpinner";
import { SettingsActionButton } from "../../ui/SettingsRows";
import { SettingsPageLink } from "../../ui/SettingsPageLink";
import { SETTINGS_PRIMARY_BUTTON_CLASS } from "../../ui/settingsStyles";
import { FORGE_ACCOUNTS_SETTINGS_TAB } from "../access/forgeAccountNav";

/**
 * 密钥页添加代码托管令牌（GH_TOKEN 等）前的就地确认（L8）：这类变量就是代码托管账号，
 * 用户点「连成账号」才提交；不能只存为普通变量，所以只有「取消」和「连成账号」。
 */
export function SecretEnvForgeConfirm({
  name,
  platform,
  busy,
  onConfirm,
  onCancel,
}: {
  name: string;
  platform: ForgePlatform;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("settings");
  const platformName = t(`forge.platform.${platform}`);
  return (
    <div
      role="group"
      aria-label={t("agent.secretEnv.forgeConfirm.title", { platform: platformName })}
      data-testid="secret-env-forge-confirm"
      className="space-y-2 rounded-chat-control bg-chat-inset px-3 py-2.5"
    >
      <div className="text-body font-medium text-fg">
        {t("agent.secretEnv.forgeConfirm.title", { platform: platformName })}
      </div>
      <p className="text-caption text-fg-muted">
        {t("agent.secretEnv.forgeConfirm.body", { name, platform: platformName })}
      </p>
      <div className="flex items-center gap-2">
        <SettingsPageLink page={FORGE_ACCOUNTS_SETTINGS_TAB}>
          {t("agent.secretEnv.forgeManage")}
        </SettingsPageLink>
        <div className="flex-1" />
        <SettingsActionButton inline disabled={busy} onClick={onCancel}>
          {t("agent.secretEnv.forgeConfirm.cancel")}
        </SettingsActionButton>
        <SettingsActionButton
          className={SETTINGS_PRIMARY_BUTTON_CLASS}
          disabled={busy}
          onClick={onConfirm}
        >
          {busy ? <RingSpinner size={12} /> : null}
          {t("agent.secretEnv.forgeConfirm.connect")}
        </SettingsActionButton>
      </div>
    </div>
  );
}
