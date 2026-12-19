import { getAppVersionInfo } from "../../api/appInfo";
import { UPDATE_MODE } from "../../api/updatePolicyConstants";
import { updateTargetForApp } from "../../api/updateTarget";
import { CMD } from "../../platform/commands";
import { isHostUpdate, type AppUpdate } from "../../platform/hostUpdate";
import { invokeCommand } from "../../platform/invoke";
import { logger } from "../../platform/log";
import {
  downloadUpdateInBackground,
  getStagedUpdate,
  installStagedUpdate,
  isBackgroundDownloadUnsupported,
} from "../../platform/updateStaging";
import type { DownloadEvent } from "../../platform/updater";
import { isMainWindow } from "../../platform/windowIdentity";
import { createHostUpdateActions } from "./hostUpdateActions";
import { getPendingUpdate } from "./pendingUpdateHandle";
import { progressFromEvent } from "./updateProgress";
import type { GetUpdateState, SetUpdateState, UpdateState } from "./updateTypes";

type UpdateInstallActions = Pick<
  UpdateState,
  "downloadAndInstall" | "downloadInBackground" | "installAndRelaunch" | "openManualInstall"
>;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Linux 上宿主给的更新带着修订号：读已就绪的安装包时只认这一份。 */
function stagedRevisionOf(update: AppUpdate | null): number | undefined {
  return isHostUpdate(update) ? (update.revision ?? undefined) : undefined;
}

/**
 * 宿主已经下好的安装包是哪个版本；没有时为 `null`。
 * 查询失败时沿用界面已知的 `knownVersion`：宿主那份安装包不会因为一次查询失败而消失。
 *
 * 只有主窗口查：宿主只许主窗口调这组命令，后台下载也只由主窗口发起。
 * 别的对话窗口不显示「已就绪」，仍可以手动「下载并安装」。
 * `update` 是宿主给的更新且带修订号时（Linux）只认这个修订号的那一份；否则和原来一样不带参数。
 */
export async function readStagedVersion(
  knownVersion: string | null,
  update: AppUpdate | null,
): Promise<string | null> {
  if (!isMainWindow()) return null;
  const revision = stagedRevisionOf(update);
  try {
    const staged = await (revision === undefined ? getStagedUpdate() : getStagedUpdate(revision));
    return staged?.version ?? null;
  } catch (error) {
    logger.warn(`读取已下载的更新安装包失败，沿用界面已知状态: ${errorMessage(error)}`);
    return knownVersion;
  }
}

/**
 * 下载 / 安装三个动作。
 *
 * - 前台「下载并安装」用 `pendingUpdateHandle` 里的句柄（由 `check()` 负责换新），边下边报进度。
 * - 后台下载和「重启并更新」交给宿主：安装包由宿主下载、验签、落盘，界面只记版本号。
 * - Linux（句柄是 `HostUpdate`）：三个动作都改走 `hostUpdateActions`，不碰更新插件的下载安装。
 */
export function createUpdateInstallActions(
  set: SetUpdateState,
  get: GetUpdateState,
): UpdateInstallActions {
  /** 本窗口正在让宿主后台下载的版本；非空时不重复发起。 */
  let backgroundVersion: string | null = null;
  const host = createHostUpdateActions(set, get);

  const onDownloadEvent = (event: DownloadEvent) => {
    set((state) => ({ progress: progressFromEvent(event, state.progress) }));
  };

  return {
    downloadAndInstall: async () => {
      // 安装包已在后台下好：不重复下载，直接安装。
      if (get().readyVersion) {
        await get().installAndRelaunch();
        return;
      }
      const update = getPendingUpdate();
      if (!update || get().status === "downloading" || get().status === "installing") return;
      if (isHostUpdate(update)) {
        await host.downloadAndInstall(update);
        return;
      }

      set({ status: "downloading", error: null, progress: null });
      try {
        await update.download(onDownloadEvent);
        set({ status: "installing" });
        await update.install();
        await invokeCommand<void>(CMD.APP_RELAUNCH);
      } catch (error) {
        logger.error("下载或安装桌面更新失败:", error);
        set({ status: "error", error: errorMessage(error) });
      }
    },

    downloadInBackground: async () => {
      const { status, latestVersion: version, readyVersion, updateMode } = get();
      // 只提示的版本不在应用内安装，不让宿主去下。
      if (updateMode === UPDATE_MODE.NOTIFY) return;
      if (status !== "available" || !version || readyVersion || backgroundVersion) return;
      const pending = getPendingUpdate();
      if (isHostUpdate(pending) && pending.version === version) {
        await host.downloadInBackground(pending);
        return;
      }

      backgroundVersion = version;
      try {
        // 宿主自己再查一次清单：通道要和界面检查更新时同一个算法、同一份输入，否则会去查别的通道。
        const { target } = updateTargetForApp(await getAppVersionInfo());
        await downloadUpdateInBackground(version, target);
      } catch (error) {
        if (isBackgroundDownloadUnsupported(error)) {
          // 这个平台或这种更新包走不了后台下载：回到手动模式，弹更新窗口让用户自己下载安装。
          logger.warn(`后台下载不可用，改为提示用户手动更新: ${errorMessage(error)}`);
          if (get().latestVersion === version) get().requestPresent();
        } else {
          logger.warn(`后台下载更新失败，下次检查时重试: ${errorMessage(error)}`);
        }
        return;
      } finally {
        backgroundVersion = null;
      }
      // 下载期间界面可能已经换了状态（用户自己点了下载、出现更新的版本、被 reset）：
      // 只在仍等着这个版本时标记就绪；其它情况留给下次检查从宿主读回。
      const current = get();
      if (current.status === "available" && current.latestVersion === version) {
        set({ status: "ready", readyVersion: version });
      }
    },

    installAndRelaunch: async () => {
      const { readyVersion, status } = get();
      if (!readyVersion || status === "downloading" || status === "installing") return;
      const pending = getPendingUpdate();
      if (isHostUpdate(pending)) {
        await host.installAndRelaunch(readyVersion, pending);
        return;
      }

      set({ status: "installing", error: null });
      try {
        // 宿主启动安装包后自己退出应用；调用正常返回时应用已经在退出。
        await installStagedUpdate(readyVersion);
      } catch (error) {
        logger.error("安装已下载的桌面更新失败:", error);
        // 宿主那份安装包用不了：回到手动流程，用户重试时由「下载并安装」从头下载。
        set({ status: "error", error: errorMessage(error), readyVersion: null });
      }
    },

    openManualInstall: host.openManualInstall,
  };
}
