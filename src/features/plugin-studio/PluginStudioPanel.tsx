import { requireAccountScopeToken } from "../../platform/accountScope";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { StudioPreviewSession, StudioValidationReport } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { pickDirectoryPath, pickSaveFilePath } from "../../platform/dialog";
import { invokeCmd } from "../../platform/invoke";
import { useConfigStore } from "../../stores/configStore";
import {
  getStudioPreview,
  installStudioPreviewDev,
  packStudioProject,
  stopStudioPreview,
  validateStudioProject,
} from "./studioApi";
import { StudioLocalModeDialog } from "./StudioLocalModeDialog";
import { StudioPreviewSurface } from "./StudioPreviewSurface";
import { usePluginStudioMode } from "./usePluginStudioMode";
import { useStudioPreviewLauncher } from "./useStudioPreviewLauncher";
import {
  SETTINGS_INLINE_ACTION_BUTTON_CLASS,
  SETTINGS_PRIMARY_BUTTON_CLASS,
} from "../settings/ui/settingsStyles";

export function PluginStudioPanel() {
  const { t } = useTranslation("kb");
  const config = useConfigStore((s) => s.config);
  const studioMode = usePluginStudioMode();
  const [root, setRoot] = useState<string | null>(null);
  const [report, setReport] = useState<StudioValidationReport | null>(null);
  const [packedPath, setPackedPath] = useState<string | null>(null);
  const [preview, setPreview] = useState<StudioPreviewSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [triggeredEpoch, setTriggeredEpoch] = useState<string | null>(null);

  const run = async (operation: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await operation();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };
  const launcher = useStudioPreviewLauncher({ run, onStarted: setPreview, preview });

  useEffect(() => {
    void invokeCmd(CMD.PLUGIN_STUDIO_GRANT_STATUS, {})
      .then(async (grant) => {
        setRoot(grant?.project_root ?? null);
        if (grant) setPreview(await getStudioPreview());
      })
      .catch(() => setRoot(null));
  }, []);

  if (!config) return null;

  const pickAndGrant = async () => {
    const projectRoot = await pickDirectoryPath({
      title: t("plugins.creator.pickSource"),
    });
    if (!projectRoot) return;
    const next = await invokeCmd(CMD.PLUGIN_STUDIO_GRANT_OPEN, { projectRoot });
    setRoot(next.project_root);
    setReport(null);
  };

  const enterCreationMode = () => run(studioMode.enter);

  const exitCreationMode = () =>
    run(async () => {
      await studioMode.exit();
      clearSession();
    });

  const grant = () => run(pickAndGrant);

  const revoke = () =>
    run(async () => {
      await invokeCmd(CMD.PLUGIN_STUDIO_GRANT_REVOKE, { scopeToken: requireAccountScopeToken() });
      clearSession();
    });

  const validate = () =>
    run(async () => {
      setReport(await validateStudioProject());
    });

  const pack = () =>
    run(async () => {
      const outputPath = await pickSaveFilePath({
        title: t("plugins.creator.pickOutput"),
        defaultPath: "plugin.seplugin",
        filters: [{ name: "StablEdge Plugin", extensions: ["seplugin"] }],
      });
      if (!outputPath) return;
      const result = await packStudioProject(outputPath);
      setPackedPath(result.packagePath);
    });

  const startPreview = () => launcher.begin();

  const stopPreview = () =>
    run(async () => {
      await stopStudioPreview();
      setPreview(null);
    });

  const installDev = () =>
    run(async () => {
      setPreview(await installStudioPreviewDev());
    });

  const clearSession = () => {
    setRoot(null);
    setReport(null);
    setPackedPath(null);
    setPreview(null);
  };

  return (
    <section className="rounded-chat-block bg-chat-block px-4 py-3.5 text-caption">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-body font-medium text-fg">{t("plugins.creator.studioTitle")}</div>
          <p className="mt-0.5 text-fg-muted">{t("plugins.creator.studioHint")}</p>
        </div>
        {config.pluginStudioEnabled ? (
          <Action disabled={busy} onClick={() => void exitCreationMode()}>
            {t("plugins.creator.studioExit")}
          </Action>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => void enterCreationMode()}
            className={SETTINGS_PRIMARY_BUTTON_CLASS}
          >
            {t("plugins.creator.studioEnter")}
          </button>
        )}
      </div>

      {config.pluginStudioEnabled && (
        <div className="mt-3 space-y-3">
          <div className="break-all text-fg-muted">
            {root ?? t("plugins.creator.studioNoGrant")}
          </div>
          <div className="flex flex-wrap gap-2">
            <Action disabled={busy} onClick={() => void grant()}>
              {t("plugins.creator.studioOpenExisting")}
            </Action>
            <Action disabled={busy || !root} onClick={() => void revoke()}>
              {t("plugins.creator.studioRevoke")}
            </Action>
            <Action disabled={busy || !root} onClick={() => void validate()}>
              {t("plugins.creator.studioValidate")}
            </Action>
            <Action disabled={busy || !root} onClick={() => void pack()}>
              {t("plugins.creator.studioPack")}
            </Action>
            <Action disabled={busy || !root} onClick={() => void startPreview()}>
              {t("plugins.creator.studioPreviewStart")}
            </Action>
            <Action disabled={busy || !preview} onClick={() => void stopPreview()}>
              {t("plugins.creator.studioPreviewStop")}
            </Action>
            <Action
              disabled={busy || !preview || preview.dev_installed}
              onClick={() => void installDev()}
            >
              {t("plugins.creator.studioDevInstall")}
            </Action>
          </div>

          {report && (
            <div className={report.valid ? "text-success" : "text-danger"}>
              {report.valid
                ? t("plugins.creator.studioValid")
                : report.issues.map((issue) => issue.message).join("\n")}
            </div>
          )}
          {packedPath && (
            <div className="break-all text-success">
              {t("plugins.creator.studioPacked", { path: packedPath })}
            </div>
          )}
          {preview && (
            <div className="space-y-2 rounded-chat-control bg-chat-inset p-2 text-fg-muted">
              <div className="break-all">
                {t("plugins.creator.studioPreviewActive", {
                  plugin: preview.plugin_id,
                  version: preview.version,
                })}
                {preview.dev_installed && (
                  <span className="ml-2 text-success">
                    {t("plugins.creator.studioDevInstalled")}
                  </span>
                )}
              </div>
              {triggeredEpoch === preview.epoch && (
                <div className="text-success">
                  {t("plugins.creator.studioPreviewAgentTriggered")}
                </div>
              )}
              {preview.workspace_session && launcher.localModeWorkers && (
                <StudioPreviewSurface
                  key={preview.workspace_session.instance_id}
                  preview={preview}
                  session={preview.workspace_session}
                  localModeWorkers={launcher.localModeWorkers}
                  onRestart={() => void startPreview()}
                  onAgentTriggered={() => setTriggeredEpoch(preview.epoch)}
                />
              )}
            </div>
          )}
          {error && <div className="text-danger">{error}</div>}
        </div>
      )}
      {launcher.prompt && (
        <StudioLocalModeDialog
          key={launcher.prompt.openCount}
          workers={launcher.prompt.workers}
          confirming={busy}
          onCancel={launcher.cancel}
          onConfirm={(selected) => void launcher.confirm(selected)}
        />
      )}
    </section>
  );
}

function Action({
  children,
  disabled,
  onClick,
}: {
  children: ReactNode;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
    >
      {children}
    </button>
  );
}
