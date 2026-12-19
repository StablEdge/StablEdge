import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmModal } from "../../../../components/Layout/projectFiles/ConfirmModal";
import { CMD } from "../../../../platform/commands";
import { invokeCommand } from "../../../../platform/invoke";
import { SettingsActionButton, SettingsControlRow, SettingsSection } from "../../ui/SettingsRows";
import { SettingsLoadFailed } from "../../ui/SettingsLoadFailed";
import { SettingsLearnMore } from "../../ui/SettingsLearnMore";
import { SANDBOX_NETWORK_SECTIONS } from "../../settingsSections";
import { useSettingsChanged } from "../../useSettingsChanged";
import { isMacOS } from "../../../../platform/os";

type SandboxNetworkAction = "install" | "repair" | "remove";

type SandboxNetworkStatus = {
  supported: boolean;
  developmentMode: boolean;
  installed: boolean;
  healthy: boolean;
  /** 服务在跑但协议版本过旧（升级后仍是老助手），需要提权修复。老宿主不返回这个字段。 */
  outdated?: boolean;
  requiresSetup: boolean;
};

export function SandboxNetworkSection({ onError }: { onError: (message: string) => void }) {
  const { t } = useTranslation("settings");
  const [status, setStatus] = useState<SandboxNetworkStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirmingRemove, setConfirmingRemove] = useState(false);

  const load = useCallback(() => {
    setLoadError(null);
    invokeCommand<SandboxNetworkStatus>(CMD.SANDBOX_NETWORK_STATUS)
      .then(setStatus)
      .catch((error: unknown) => setLoadError(String(error)));
  }, []);

  useEffect(load, [load]);
  // 终端或另一个窗口装卸了助手：重读状态。
  useSettingsChanged(SANDBOX_NETWORK_SECTIONS, load);

  const configure = async (action: SandboxNetworkAction) => {
    setBusy(true);
    try {
      setStatus(
        await invokeCommand<SandboxNetworkStatus>(CMD.SANDBOX_NETWORK_CONFIGURE, { action }),
      );
    } catch (error) {
      onError(t("agent.sandboxNetwork.failed", { error: String(error) }));
    } finally {
      setBusy(false);
      setConfirmingRemove(false);
    }
  };

  // 页名已是「Skill 脚本沙箱联网」，三种状态都不再挂同名小节标题（12-01）。
  if (loadError) {
    return (
      <SettingsSection>
        <SettingsLoadFailed error={loadError} onRetry={load} />
      </SettingsSection>
    );
  }
  if (!status) return null;
  if (!status.supported) {
    // mac 分支：整页已按 windowsOnly 隐藏；深链进来也不显示「只在 Windows 上提供」这段。
    if (isMacOS()) return null;
    return (
      <SettingsSection>
        <SettingsControlRow
          title={t("agent.sandboxNetwork.unsupported")}
          description={t("agent.sandboxNetwork.unsupportedDesc")}
        >
          {null}
        </SettingsControlRow>
      </SettingsSection>
    );
  }

  return (
    <SettingsSection>
      <SettingsControlRow
        title={
          status.developmentMode
            ? t("agent.sandboxNetwork.devSetupRequired")
            : status.healthy
              ? t("agent.sandboxNetwork.ready")
              : status.outdated
                ? t("agent.sandboxNetwork.outdated")
                : t("agent.sandboxNetwork.setupRequired")
        }
        description={
          status.developmentMode ? (
            t("agent.sandboxNetwork.devDescription")
          ) : (
            <>
              {t("agent.sandboxNetwork.description")}
              <SettingsLearnMore title={t("agent.sandboxNetwork.title")}>
                {t("agent.sandboxNetwork.descriptionDetail")}
              </SettingsLearnMore>
            </>
          )
        }
      >
        {!status.developmentMode && (
          <div className="flex gap-2">
            <SettingsActionButton
              inline
              disabled={busy}
              onClick={() => void configure(status.installed ? "repair" : "install")}
            >
              {status.installed
                ? t("agent.sandboxNetwork.repair")
                : t("agent.sandboxNetwork.enable")}
            </SettingsActionButton>
            {status.installed && (
              <SettingsActionButton
                inline
                disabled={busy}
                onClick={() => setConfirmingRemove(true)}
              >
                {t("agent.sandboxNetwork.remove")}
              </SettingsActionButton>
            )}
          </div>
        )}
      </SettingsControlRow>
      {confirmingRemove && (
        <ConfirmModal
          title={t("agent.sandboxNetwork.removeConfirm.title")}
          message={t("agent.sandboxNetwork.removeConfirm.message")}
          confirmLabel={t("agent.sandboxNetwork.remove")}
          confirming={busy}
          onConfirm={() => void configure("remove")}
          onCancel={() => setConfirmingRemove(false)}
        />
      )}
    </SettingsSection>
  );
}
