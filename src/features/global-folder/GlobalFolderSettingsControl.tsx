import { useState } from "react";
import { AlertTriangle, FolderCog } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import {
  SettingsActionButton,
  SettingsControlRow,
  SettingsSection,
} from "../settings/ui/SettingsRows";
import { transientSuccess, useTransientMessage } from "../settings/ui/useTransientMessage";
import { pickDirectoryPath } from "../../platform/dialog";
import { hostTextKey } from "../../platform/linuxTextKeys";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { useWorkspaceStore } from "../../stores/workspaceStore";

/** 盘符根目录（`C:\`、`D:/`）：宿主新选时会拒绝，旧配置里仍可能存在，算风险。 */
const DRIVE_ROOT_RE = /^[A-Za-z]:[\\/]?$/;

/**
 * 只在有风险时才提示（D11）：目录当前不可用（宿主 `directory_availability` 读不到），
 * 或者落在磁盘根目录。路径正常可用时不再常驻警告。
 */
function globalFolderRisk(path: string, availability: string): "unavailable" | "root" | null {
  if (!path) return null;
  if (availability === "unavailable") return "unavailable";
  if (DRIVE_ROOT_RE.test(path.trim())) return "root";
  return null;
}

export function GlobalFolderSettingsControl() {
  const { t } = useTranslation("shell");
  const path = useWorkspaceStore((state) => state.state?.projects_home ?? "");
  const availability = useWorkspaceStore(
    (state) => state.state?.projects_home_availability ?? "unconfigured",
  );
  const setHome = useWorkspaceStore((state) => state.setHome);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const saved = useTransientMessage();
  const risk = globalFolderRisk(path, availability);

  const change = async () => {
    const selected = await pickDirectoryPath({
      title: t("globalFolder.pickerTitle"),
      defaultPath: path || undefined,
    });
    if (!selected) return;
    setSaving(true);
    setError("");
    try {
      await setHome(selected);
      saved.show(transientSuccess(t("globalFolder.saved")));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsSection title={t("globalFolder.settingsTitle")} icon={<FolderCog size={16} />}>
      <SettingsControlRow
        title={t("globalFolder.settingsLabel")}
        description={
          <span className="truncate" title={path}>
            {path}
          </span>
        }
      >
        <SettingsActionButton onClick={() => void change()} disabled={saving}>
          {saving ? t("globalFolder.saving") : t("globalFolder.change")}
        </SettingsActionButton>
      </SettingsControlRow>
      {risk && (
        <p
          data-testid="global-folder-risk"
          className="flex items-start gap-2 px-4 pb-3 text-caption text-danger"
        >
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          <span>
            {risk === "unavailable"
              ? t("globalFolder.unavailableWarning")
              : t(hostTextKey("globalFolder.errors.systemRoot"))}
          </span>
        </p>
      )}
      {saved.message && !error && (
        <p className="px-4 pb-3 text-caption text-fg-subtle" aria-live="polite">
          {saved.message}
        </p>
      )}
      {error && (
        <div className="px-4 pb-3">
          <InlineAlert tone="danger" role="alert">
            {error}
          </InlineAlert>
        </div>
      )}
    </SettingsSection>
  );
}
