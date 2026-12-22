import { Loader2, MoonStar } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import {
  BatteryThresholdChoice,
  LidApprovalRow,
  lidApprovalPending,
  LID_LOGIN_ITEM_APP,
  LidStatusText,
  lidWizardStepAvailable,
  MAC_LID_TESTID,
  useLidAwake,
} from "../../../../features/mac-lid";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { SettingsSection, SettingsToggleRow } from "../../ui/SettingsRows";

/**
 * 设置 › 窗口与启动 › 合盖继续工作（macOS 专属，保护清单 §47）。
 * 本机不支持（macOS 12）时整节不显示；开发态裸二进制显示但不可用。
 * 12-17 用户定稿：不再单列「后台助手」行，状态并进开关下的一行；待允许时紧跟「还差一步」一行；
 * 打开后才出现电量、过热两行；「卸载后台助手」降为底部灰色文字按钮，装过助手才出现。
 */
export function MacLidSection() {
  const { t } = useTranslation("settings");
  const lid = useLidAwake();
  const { status, busy, error, update, openLoginItems, uninstall } = lid;
  if (!lidWizardStepAvailable(status) || !status) return null;

  const usable = status.supported;
  const enabled = status.config.enabled;
  const helper = status.helper;
  const pending = lidApprovalPending(status);
  const registered = helper === "enabled" || helper === "requires_approval";

  return (
    <SettingsSection title={t("macLid.title")} icon={<MoonStar size={16} />}>
      <SettingsToggleRow
        title={
          <span className="flex items-center gap-2">
            {t("macLid.title")}
            {busy ? <Loader2 size={14} className="animate-spin text-fg-muted" /> : null}
          </span>
        }
        ariaLabel={t("macLid.title")}
        description={
          <span className="flex flex-col gap-0.5">
            <LidStatusText status={status} />
            {enabled && helper === "enabled" ? (
              <span className="text-fg-muted">
                {t("macLid.helper.quitHint", { app: LID_LOGIN_ITEM_APP })}
              </span>
            ) : null}
          </span>
        }
        checked={enabled}
        disabled={!usable || busy}
        onChange={(next) => void update({ enabled: next })}
      />
      {pending ? <LidApprovalRow busy={busy} onOpen={() => void openLoginItems()} /> : null}
      {enabled ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5">
            <div className="min-w-0 flex-1">
              <div className="text-body font-medium text-fg">{t("macLid.threshold.title")}</div>
              <p className="mt-0.5 text-caption text-fg-muted">{t("macLid.threshold.desc")}</p>
            </div>
            <BatteryThresholdChoice
              value={status.config.batteryThreshold}
              disabled={busy}
              onChange={(next) => void update({ batteryThreshold: next })}
            />
          </div>
          <SettingsToggleRow
            title={t("macLid.thermal.title")}
            description={t("macLid.thermal.desc")}
            checked={status.config.thermalGuard}
            disabled={busy}
            onChange={(next) => void update({ thermalGuard: next })}
          />
        </>
      ) : null}
      {usable && registered && !pending ? (
        <div className="flex justify-end px-4 py-2">
          <button
            type="button"
            onClick={() => void uninstall()}
            disabled={busy}
            data-testid={MAC_LID_TESTID.UNINSTALL}
            className="text-caption text-fg-muted transition-colors hover:text-fg disabled:opacity-50"
          >
            {t("macLid.helper.uninstall")}
          </button>
        </div>
      ) : null}
      {error ? (
        <div className="px-4 pb-3">
          <InlineAlert tone="danger" role="alert">
            {t("macLid.error", { error })}
          </InlineAlert>
        </div>
      ) : null}
    </SettingsSection>
  );
}
