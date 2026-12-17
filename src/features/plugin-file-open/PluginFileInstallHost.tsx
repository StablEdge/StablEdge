import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PluginManifest } from "../../generated/commands";
import { formatList } from "../../i18n/formatters";
import type { PluginInstallGrantSelection } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { isErrorCode } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { previewPluginPackage } from "../../platform/pluginWorkspace";
import { PreviewConfirmDialog } from "../../shared/ui/PreviewConfirmDialog";
import { ModalShell } from "../../shared/ui/ModalShell";
import { listPlugins, setPluginEnabled } from "../knowledge-plugins/api";
import { PluginInstallPreview } from "../knowledge-plugins/PluginInstallPreview";
import {
  installAndSaveLaunchMode,
  installReviewDefaults,
  openInstallMainWindows,
  type InstallLaunchRequest,
  type InstallMainWindowsRequest,
  type PluginInstallReviewDefaults,
} from "../knowledge-plugins/pluginInstallLaunch";
import type { PluginInstallLaunchMode } from "../knowledge-plugins/pluginInstallLaunchModel";
import { pluginErrorMessage } from "../knowledge-plugins/pluginError";
import { useLocalModePrompt } from "../knowledge-plugins/useLocalModePrompt";
import { usePluginWorkspaceStore } from "../plugin-workspace";
import { usePluginFileOpenStore } from "./pluginFileOpenStore";

interface InstallReview extends PluginInstallReviewDefaults {
  path: string;
  manifest: PluginManifest;
  /** 同一插件 id 的同一版本已安装：审阅框提示将覆盖重装，须勾选确认后才能安装。 */
  alreadyInstalled: boolean;
}

/** 重装时沿用已授予的可选权限、当前启动方式与用户拒绝过的权限，与能力页的安装预览同一套默认值。 */
async function buildReview(path: string): Promise<InstallReview> {
  const manifest = await previewPluginPackage(path);
  const installed = (await listPlugins()).find((plugin) => plugin.pluginId === manifest.plugin_id);
  return {
    path,
    manifest,
    ...installReviewDefaults(installed),
    alreadyInstalled: installed?.version === manifest.version,
  };
}

/**
 * 双击 `.seplugin` 后在当前页面直接弹的安装审阅框，挂在工作区根上，不切页。
 *
 * 审阅、安装、启用（含本电脑模式授权与顶部栏冲突）都复用能力页插件区的同一套组件，
 * 安装仍须用户在审阅框里确认。
 */
export function PluginFileInstallHost() {
  const { t } = useTranslation("kb");
  const current = usePluginFileOpenStore((s) => s.queue[0] ?? null);
  const dequeue = usePluginFileOpenStore((s) => s.dequeue);
  const localMode = useLocalModePrompt();
  const [review, setReview] = useState<InstallReview | null>(null);
  const [installing, setInstalling] = useState(false);
  // 存原始失败原因，渲染时再翻译：拉审阅的 effect 不依赖 `t`，切语言（`t` 变化）时不会重拉包、
  // 重建审阅框把用户已勾的确认清掉。
  const [error, setError] = useState<{ reason: unknown } | null>(null);
  // 顶部栏冲突时启用推迟到用户确认替换之后，开主窗口要跟着带过去。启动方式在安装成功后
  // 已经保存：用户取消替换时插件留在「已安装未启用」，启动方式仍然保留。
  const [conflict, setConflict] = useState<{
    pluginId: string;
    ids: string[];
    launch: InstallMainWindowsRequest;
  } | null>(null);

  useEffect(() => {
    if (!current) return;
    let cancelled = false;
    setReview(null);
    setError(null);
    buildReview(current)
      .then((next) => !cancelled && setReview(next))
      .catch((reason) => {
        logger.error("[plugin-file-open] preview failed", reason);
        if (!cancelled) setError({ reason });
      });
    return () => {
      cancelled = true;
    };
  }, [current]);

  const finish = useCallback(() => {
    setReview(null);
    setError(null);
    setConflict(null);
    dequeue();
  }, [dequeue]);

  /** 返回是否真的启用了：用户在本电脑模式授权里取消时不启用。 */
  const enable = async (pluginId: string, replaceTopbar = false): Promise<boolean> => {
    const plugin = (await listPlugins()).find((item) => item.pluginId === pluginId);
    if (plugin && !(await localMode.ensure(plugin))) return false;
    await setPluginEnabled(pluginId, true, replaceTopbar);
    return true;
  };

  const confirmInstall = async (
    selection: PluginInstallGrantSelection[],
    enableAfterInstall: boolean,
    approveTrustedWorkers: boolean,
    launchMode: PluginInstallLaunchMode | null,
  ) => {
    if (!review) return;
    const { manifest } = review;
    const pluginId = manifest.plugin_id;
    const launch: InstallLaunchRequest = { pluginId, manifest, launchMode };
    setInstalling(true);
    try {
      // 启动方式在安装成功后就保存，与是否启用、启用是否成功无关。
      await installAndSaveLaunchMode(
        { path: review.path, selection, approveTrustedWorkers },
        launch,
      );
      setReview(null);
      if (enableAfterInstall && (await enable(pluginId))) await openInstallMainWindows(launch);
      finish();
    } catch (reason) {
      if (isErrorCode(reason, ERROR_CODE.PLUGIN_TOPBAR_CONFLICT)) {
        setConflict({ pluginId, ids: reason.details?.conflictingPluginIds ?? [], launch });
      } else {
        logger.error("[plugin-file-open] install failed", reason);
        setReview(null);
        setError({ reason });
      }
    } finally {
      setInstalling(false);
      void usePluginWorkspaceStore.getState().refresh();
    }
  };

  const confirmReplaceTopbar = async () => {
    if (!conflict) return;
    setInstalling(true);
    try {
      if (await enable(conflict.pluginId, true)) await openInstallMainWindows(conflict.launch);
      finish();
    } catch (reason) {
      logger.error("[plugin-file-open] enable failed", reason);
      setConflict(null);
      setError({ reason });
    } finally {
      setInstalling(false);
      void usePluginWorkspaceStore.getState().refresh();
    }
  };

  return (
    <>
      {review && (
        <PluginInstallPreview
          manifest={review.manifest}
          confirming={installing}
          initialSelectedOptionalPermissions={review.initialSelectedOptionalPermissions}
          alreadyInstalled={review.alreadyInstalled}
          currentLaunchMode={review.currentLaunchMode}
          declinedOptionalPermissions={review.declinedOptionalPermissions}
          onCancel={finish}
          onConfirm={(selection, enableAfterInstall, approveTrustedWorkers, launchMode) =>
            void confirmInstall(selection, enableAfterInstall, approveTrustedWorkers, launchMode)
          }
        />
      )}

      {conflict && (
        <PreviewConfirmDialog
          title={t("plugins.topbarConflict.title", { defaultValue: "顶部栏分区冲突" })}
          description={t("plugins.topbarConflict.description", {
            defaultValue: "启用此插件将停用占用相同顶部栏分区的插件。",
          })}
          cancelLabel={t("plugins.uninstallDialog.cancel")}
          confirmLabel={t("plugins.topbarConflict.confirm", {
            defaultValue: "停用冲突插件并启用",
          })}
          confirming={installing}
          onCancel={finish}
          onConfirm={() => void confirmReplaceTopbar()}
        >
          <p className="break-all text-caption text-fg-muted">{formatList(conflict.ids)}</p>
        </PreviewConfirmDialog>
      )}

      {error && (
        <ModalShell
          title={t("plugins.fileOpen.errorTitle")}
          onClose={finish}
          footer={
            <button
              type="button"
              onClick={finish}
              className="rounded-lg bg-brand-500 px-4 py-2 text-body font-medium text-on-accent transition-colors hover:bg-brand-600"
            >
              {t("plugins.fileOpen.close")}
            </button>
          }
        >
          <p className="break-words text-body text-fg-muted">
            {pluginErrorMessage(error.reason, t)}
          </p>
          {current && <p className="mt-2 break-all text-caption text-fg-muted">{current}</p>}
        </ModalShell>
      )}

      {localMode.dialog}
    </>
  );
}
