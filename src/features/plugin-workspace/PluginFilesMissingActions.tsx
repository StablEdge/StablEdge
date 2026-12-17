import { Loader2, PackageOpen, Trash2 } from "../../shared/ui/icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { requestAbilityFocus } from "../../stores/abilityFocusRequestStore";
import type { WorkspaceLeafId } from "../../stores/workspaceLayoutTree";
import { uninstallPlugin } from "../knowledge-plugins/api";
import { errorMessage } from "./pluginWorkspaceEntries";
import { usePluginWorkspaceStore } from "./pluginWorkspaceStore";

const BUTTON_CLASS =
  "inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-caption font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50";
const NEUTRAL_CLASS = `${BUTTON_CLASS} border-border bg-surface text-fg hover:bg-surface-hover`;
const DANGER_CLASS = `${BUTTON_CLASS} border-danger-border bg-surface text-danger hover:bg-danger-soft`;

/**
 * 插件包文件缺失或损坏（`files_missing`）时面板里的出路：重新安装，或卸载。
 *
 * 「重新安装」只把用户带到能力页的这个插件那儿——安装必须走那边的权限审阅，这里不自己装。
 * 「卸载」要再点一次确认，保留插件数据；宿主从不自动删登记，删不删由用户定。
 */
export function PluginFilesMissingActions({
  leafId,
  pluginId,
}: {
  leafId: WorkspaceLeafId;
  pluginId: string;
}) {
  const { t } = useTranslation("workspace");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const uninstall = async () => {
    setBusy(true);
    setError(null);
    try {
      await uninstallPlugin(pluginId, false);
      const store = usePluginWorkspaceStore.getState();
      await store.close(leafId);
      await store.refresh();
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col items-center gap-2" data-plugin-files-missing-actions={pluginId}>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          onClick={() => requestAbilityFocus("plugin", pluginId)}
          className={NEUTRAL_CLASS}
        >
          <PackageOpen size={14} />
          {t("pluginWorkspace.recovery.filesMissingReinstall")}
        </button>
        {confirming ? (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => void uninstall()}
              className={DANGER_CLASS}
            >
              {busy ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
              {t("pluginWorkspace.recovery.filesMissingUninstallConfirm")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirming(false)}
              className={NEUTRAL_CLASS}
            >
              {t("pluginWorkspace.recovery.filesMissingCancel")}
            </button>
          </>
        ) : (
          <button type="button" onClick={() => setConfirming(true)} className={NEUTRAL_CLASS}>
            <Trash2 size={14} />
            {t("pluginWorkspace.recovery.filesMissingUninstall")}
          </button>
        )}
      </div>
      {confirming ? (
        <p className="max-w-lg text-caption text-fg-muted">
          {t("pluginWorkspace.recovery.filesMissingUninstallHint")}
        </p>
      ) : null}
      {error ? (
        <p className="line-clamp-3 max-w-lg text-caption text-danger" title={error}>
          {error}
        </p>
      ) : null}
    </div>
  );
}
