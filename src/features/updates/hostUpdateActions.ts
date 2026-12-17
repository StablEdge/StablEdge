/**
 * Linux 上的下载 / 安装动作：安装包全由宿主下载、验签、落盘，安装交给更新安装小程序（会弹系统授权框）。
 * 更新插件自己的下载安装在这条路上一次都不调。
 *
 * - 「下载并安装」和强制更新：宿主下载（没有进度，界面只显示「正在下载」）→ 安装 → 宿主重启应用。
 * - 后台下载：和上面共用同一次宿主下载，不会同时让宿主下两次。
 * - 安装失败：应用照常运行，界面按错误码提示，并一直给「重试」和「手动安装」；
 *   宿主没丢掉安装包时保留就绪，重试直接再装，不重新下载。包管理器被占用（小程序 20）也不自动重试。
 */
import { UPDATE_DOWNLOAD_PAGE_URL, UPDATE_TARGET } from "../../api/updatePolicyConstants";
import type { HostUpdate } from "../../platform/hostUpdate";
import { logger } from "../../platform/log";
import { openExternal } from "../../platform/shell";
import { downloadUpdateInBackground, installStagedUpdate } from "../../platform/updateStaging";
import { discardsStagedPackage, hostErrorCode, isHostInstallUnavailable } from "./hostUpdateErrors";
import type { GetUpdateState, SetUpdateState } from "./updateTypes";

export interface HostUpdateActions {
  downloadAndInstall: (update: HostUpdate) => Promise<void>;
  downloadInBackground: (update: HostUpdate) => Promise<void>;
  installAndRelaunch: (version: string, update: HostUpdate) => Promise<void>;
  openManualInstall: () => Promise<void>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 修订号只在清单带了时传：不传宿主就不核对。 */
function revisionArg(update: HostUpdate): number | undefined {
  return update.revision ?? undefined;
}

export function createHostUpdateActions(
  set: SetUpdateState,
  get: GetUpdateState,
): HostUpdateActions {
  /** 正在进行的那一次宿主下载；前台和后台共用。 */
  let staging: { version: string; done: Promise<unknown> } | null = null;

  /** 让宿主下载 `update`；同一版本已经在下时等那一次，不再发第二次。 */
  function stage(update: HostUpdate): Promise<unknown> {
    if (staging?.version === update.version) return staging.done;
    // Linux 上宿主自己认包类型，不看这里传的通道。
    const done = downloadUpdateInBackground(
      update.version,
      UPDATE_TARGET.LINUX,
      revisionArg(update),
    ).finally(() => {
      if (staging?.done === done) staging = null;
    });
    staging = { version: update.version, done };
    return done;
  }

  async function installAndRelaunch(version: string, update: HostUpdate): Promise<void> {
    set({ status: "installing", error: null, errorCode: null });
    try {
      // 装好后宿主自己重启应用，这里等不到返回；正常返回说明已有一次安装在进行。
      const revision = update.version === version ? revisionArg(update) : undefined;
      await installStagedUpdate(version, revision);
    } catch (error) {
      const code = hostErrorCode(error);
      logger.error("安装 Linux 更新失败，应用照常运行:", error);
      set({
        status: "error",
        error: errorMessage(error),
        errorCode: code,
        readyVersion: discardsStagedPackage(code) ? null : version,
      });
    }
  }

  return {
    installAndRelaunch,

    downloadAndInstall: async (update) => {
      set({ status: "downloading", error: null, errorCode: null, progress: null });
      try {
        await stage(update);
      } catch (error) {
        logger.error("下载 Linux 更新安装包失败:", error);
        set({ status: "error", error: errorMessage(error), errorCode: hostErrorCode(error) });
        return;
      }
      // 下载期间被 reset 或换了版本：不接着装。
      if (get().status !== "downloading" || get().latestVersion !== update.version) return;
      set({ status: "ready", readyVersion: update.version });
      await installAndRelaunch(update.version, update);
    },

    downloadInBackground: async (update) => {
      try {
        await stage(update);
      } catch (error) {
        if (isHostInstallUnavailable(error)) {
          // 这个构建或这台机器装不了：把更新窗口弹给用户，那里有「手动安装」。
          logger.warn(`Linux 应用内安装不可用，提示用户手动安装: ${errorMessage(error)}`);
          const current = get();
          if (current.status !== "available" || current.latestVersion !== update.version) return;
          // 窗口一打开就说明装不了，并给「手动安装」，不用先点一次下载才知道。
          set({ status: "error", error: errorMessage(error), errorCode: hostErrorCode(error) });
          current.requestPresent();
        } else {
          logger.warn(`后台下载 Linux 更新失败，下次检查时重试: ${errorMessage(error)}`);
        }
        return;
      }
      const current = get();
      if (current.status === "available" && current.latestVersion === update.version) {
        set({ status: "ready", readyVersion: update.version });
      }
    },

    openManualInstall: async () => {
      try {
        await openExternal(UPDATE_DOWNLOAD_PAGE_URL);
      } catch (error) {
        // 按钮还在，用户可以再点一次。
        logger.warn(`打开手动安装下载页失败: ${String(error)}`);
      }
    },
  };
}
