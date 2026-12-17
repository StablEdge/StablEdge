import { useState } from "react";
import { AlertTriangle, FolderOpen, ShieldCheck } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { CustomTitlebar } from "../../components/chrome/CustomTitlebar";
import { pickDirectoryPath } from "../../platform/dialog";
import { CommandError } from "../../platform/invoke";
import { hostTextKey } from "../../platform/linuxTextKeys";
import { useWorkspaceStore } from "../../stores/workspaceStore";

const VALIDATION_KEYS: Record<string, string> = {
  GLOBAL_HOME_NOT_ABSOLUTE: "globalFolder.errors.absolute",
  GLOBAL_HOME_NOT_DIRECTORY: "globalFolder.errors.directory",
  GLOBAL_HOME_SYMLINK_DENIED: "globalFolder.errors.symlink",
  GLOBAL_HOME_SYSTEM_ROOT_DENIED: "globalFolder.errors.systemRoot",
  GLOBAL_HOME_SYSTEM_PATH_DENIED: "globalFolder.errors.systemPath",
  GLOBAL_HOME_NON_LOCAL_DENIED: "globalFolder.errors.nonLocal",
  GLOBAL_HOME_BROAD_ROOT_DENIED: "globalFolder.errors.broadRoot",
  GLOBAL_HOME_PRIVATE_PATH_DENIED: "globalFolder.errors.privatePath",
  GLOBAL_HOME_NOT_READABLE: "globalFolder.errors.readable",
  GLOBAL_HOME_NOT_EMPTY: "globalFolder.errors.notEmpty",
};

export function GlobalFolderSetup({ settingsMode = false }: { settingsMode?: boolean }) {
  const { t } = useTranslation("shell");
  const currentPath = useWorkspaceStore((state) => state.state?.projects_home ?? "");
  const unavailable = useWorkspaceStore(
    (state) => state.state?.projects_home_availability === "unavailable",
  );
  const setHome = useWorkspaceStore((state) => state.setHome);
  const [selectedPath, setSelectedPath] = useState(currentPath);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const choose = async () => {
    const selected = await pickDirectoryPath({
      title: t("globalFolder.pickerTitle"),
      defaultPath: selectedPath || undefined,
    });
    if (selected) {
      setSelectedPath(selected);
      setError("");
    }
  };

  const save = async () => {
    if (!selectedPath || saving) return;
    setSaving(true);
    setError("");
    try {
      await setHome(selectedPath);
    } catch (cause) {
      const message = CommandError.is(cause) ? cause.message : String(cause);
      const validationCode = Object.keys(VALIDATION_KEYS).find((code) => message.includes(code));
      setError(validationCode ? t(hostTextKey(VALIDATION_KEYS[validationCode])) : message);
    } finally {
      setSaving(false);
    }
  };

  const card = (
    <div className="w-full max-w-xl border border-border bg-surface-elevated p-8 shadow-xl">
      <div className="mb-6 flex h-12 w-12 items-center justify-center rounded-xl bg-brand-500/10 text-brand-500">
        <ShieldCheck size={24} />
      </div>
      <h1 className="text-heading text-fg-primary">{t("globalFolder.title")}</h1>
      <p className="mt-2 text-body leading-6 text-fg-muted">{t("globalFolder.description")}</p>
      <p className="mt-3 flex items-start gap-2 text-caption text-warning">
        <AlertTriangle size={14} className="mt-0.5 shrink-0" />
        <span>
          {unavailable
            ? t("globalFolder.unavailableWarning", {
                defaultValue:
                  "原外置目录当前不可用，且不会被空目录替代。请重新连接磁盘或选择新的空目录。",
              })
            : t("globalFolder.externalWarning", {
                defaultValue: "此目录位于账号容器外；其他账号可配置并共享同一目录。",
              })}
        </span>
      </p>
      {unavailable && (
        <p className="mt-3 flex items-start gap-2 text-caption text-warning">
          <span>
            {t("globalFolder.chooseReplacement", {
              defaultValue: "重新连接后可继续使用原目录；选择新目录会更新当前账号的引用。",
            })}
          </span>
        </p>
      )}
      <div className="mt-6">
        <button
          type="button"
          onClick={() => void choose()}
          className="flex w-full items-center gap-3 border border-border bg-surface px-4 py-3 text-left text-body text-fg-primary hover:bg-surface-hover"
        >
          <FolderOpen size={18} className="shrink-0 text-fg-muted" />
          <span className="min-w-0 flex-1 truncate">
            {selectedPath || t("globalFolder.choosePlaceholder")}
          </span>
        </button>
        <p className="mt-2 text-caption text-fg-subtle">
          {t(hostTextKey("globalFolder.emptyHint"))}
        </p>
        {error && <p className="mt-3 text-caption text-danger">{error}</p>}
      </div>
      <button
        type="button"
        disabled={!selectedPath || saving}
        onClick={() => void save()}
        className="mt-6 w-full bg-brand-500 px-4 py-2.5 text-body font-medium text-on-accent hover:bg-brand-600 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {saving ? t("globalFolder.saving") : t("globalFolder.confirm")}
      </button>
    </div>
  );

  if (settingsMode) return card;
  // 首次登录的独立页面：窗口无系统边框，必须自带标题栏才能拖动 / 最大化 / 关闭（0007）。
  return (
    <main className="flex min-h-screen flex-col bg-surface">
      <CustomTitlebar />
      <div className="flex flex-1 items-center justify-center p-6">{card}</div>
    </main>
  );
}
