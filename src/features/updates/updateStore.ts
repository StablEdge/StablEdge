import { create } from "zustand";

import { getAppVersionInfo } from "../../api/appInfo";
import {
  UPDATE_DOWNLOAD_PAGE_URL,
  UPDATE_MODE,
  type UpdateMode,
} from "../../api/updatePolicyConstants";
import { updateTargetForApp, type UpdateTarget } from "../../api/updateTarget";
import { logger } from "../../platform/log";
import { openExternal } from "../../platform/shell";
import { checkForAppUpdate, isUpdaterEnabled } from "../../platform/updater";
import {
  deliveryForVersion,
  NO_UPDATE_DELIVERY,
  notifyOnlyVersion,
  resolvePolicyDelivery,
  type PolicyDelivery,
} from "./deviceRollout";
import { closePendingUpdate, closeUpdateHandle, setPendingUpdate } from "./pendingUpdateHandle";
import { readUpdatePolicy, type UpdatePolicy } from "./staticUpdatePolicy";
import { createUpdateInstallActions, readStagedVersion } from "./updateInstallActions";
import type { ReleaseImagesState, UpdateState, UpdateStatus } from "./updateTypes";

export type {
  ReleaseImagesState,
  UpdateCheckTrigger,
  UpdateProgress,
  UpdateStatus,
} from "./updateTypes";

/** 每次开窗 / 关窗 / 重新检查递增；过期的刷新结果按代号丢弃。 */
let releaseImagesGeneration = 0;

const EMPTY_STATE = {
  status: "idle" as const,
  trigger: null,
  currentVersion: null,
  latestVersion: null,
  releaseNotes: null,
  releaseImages: [] as string[],
  releaseImagesState: "stale" as ReleaseImagesState,
  progress: null,
  error: null,
  canDownload: false,
  forceUpdate: false,
  updateMode: UPDATE_MODE.IN_APP as UpdateMode,
  downloadPageUrl: UPDATE_DOWNLOAD_PAGE_URL,
  ...NO_UPDATE_DELIVERY,
  readyVersion: null,
  modalOpen: false,
  presentPending: false,
};

/**
 * 低于底线又没有可装的包（DAB 应答 `update_available=false, force_update=true`）：只能去官网下载。
 * 按只提示的版本处理；和只提示同理不锁界面。清单里真带着安装包时仍走应用内安装。
 */
function belowFloorWithoutPackage(policy: UpdatePolicy | null, hasPackage: boolean): boolean {
  return !hasPackage && policy?.updateAvailable === false && policy.forceUpdate;
}

/**
 * 检查更新时拿到的配图地址：弹窗未开时只作预存（stale，开窗会重签）；
 * 弹窗已开时这份就是刚签的，直接视为 fresh 并顶掉进行中的开窗刷新。
 * policy 读取失败且弹窗已开时不动，保留开窗刷新的结果。
 */
function releaseImagesFromCheck(
  policy: UpdatePolicy | null,
  modalOpen: boolean,
): Partial<Pick<UpdateState, "releaseImages" | "releaseImagesState">> {
  if (!modalOpen)
    return { releaseImages: policy?.releaseImages ?? [], releaseImagesState: "stale" };
  if (!policy) return {};
  releaseImagesGeneration++;
  return { releaseImages: policy.releaseImages, releaseImagesState: "fresh" };
}

/**
 * 读策略，顺带算好策略里那一版在本机怎么推。整个过程和 updater 检查并行，
 * 这样检查结果回来后到「这次结果是否作废」的判断之间只剩向宿主读已就绪安装包这一次等待。
 * 策略读不到按推荐更新处理。
 */
async function readPolicyForCheck(
  currentVersion: string,
  updateTarget: UpdateTarget,
): Promise<{ policy: UpdatePolicy | null; policyDelivery: PolicyDelivery | null }> {
  let policy: UpdatePolicy | null = null;
  try {
    policy = await readUpdatePolicy(currentVersion, updateTarget);
  } catch (error) {
    logger.warn(`读取更新策略失败，按推荐更新处理: ${String(error)}`);
  }
  return { policy, policyDelivery: await resolvePolicyDelivery(policy) };
}

/** 检查失败后回到哪个静止状态：已就绪的安装包和已发现的更新都不因一次失败丢掉。 */
function restingStatusAfterFailedCheck(
  previousStatus: UpdateStatus,
  readyVersion: string | null,
): UpdateStatus {
  if (readyVersion) return "ready";
  return previousStatus === "available" ? "available" : "idle";
}

export const useUpdateStore = create<UpdateState>((set, get) => {
  /** 开窗时重签配图地址；只动 releaseImages，不碰 updater 句柄 / 版本 / 强制标志。 */
  async function refreshReleaseImages(generation: number): Promise<void> {
    const isCurrent = () => generation === releaseImagesGeneration && get().modalOpen;
    try {
      const versionInfo = await getAppVersionInfo();
      const policy = await readUpdatePolicy(versionInfo.version, updateTargetForApp(versionInfo));
      if (!isCurrent()) return;
      set({ releaseImages: policy.releaseImages, releaseImagesState: "fresh" });
    } catch (error) {
      if (!isCurrent()) return;
      logger.warn(`打开更新弹窗时刷新配图地址失败，右栏保留占位: ${String(error)}`);
      set({ releaseImagesState: "failed" });
    }
  }

  return {
    ...EMPTY_STATE,
    ...createUpdateInstallActions(set, get),

    openModal: () => {
      const { canDownload, modalOpen } = get();
      if (!canDownload) return;
      if (modalOpen) {
        set({ presentPending: false });
        return;
      }
      const generation = ++releaseImagesGeneration;
      set({ modalOpen: true, presentPending: false, releaseImagesState: "refreshing" });
      void refreshReleaseImages(generation);
    },

    closeModal: () => {
      // 强制更新不允许关闭；下载/安装中关闭会失去进度可见性，同样禁止。
      const { forceUpdate, status } = get();
      if (forceUpdate || status === "downloading" || status === "installing") return;
      releaseImagesGeneration++;
      set({ modalOpen: false, presentPending: false, releaseImagesState: "stale" });
    },

    requestPresent: () => {
      if (get().canDownload) set({ presentPending: true });
    },

    check: async (trigger = "manual") => {
      const previousStatus = get().status;
      if (
        previousStatus === "checking" ||
        previousStatus === "downloading" ||
        previousStatus === "installing"
      ) {
        return previousStatus;
      }

      if (!isUpdaterEnabled()) {
        if (trigger === "manual") {
          set({ status: "error", trigger, error: "updater-disabled" });
          return "error";
        }
        return get().status;
      }

      set({ status: "checking", trigger, error: null, progress: null });
      try {
        const versionInfo = await getAppVersionInfo();
        // 策略和清单用同一份通道：Win11 包装在 Win10 上时两边都走 windows-10。
        const updateTarget = updateTargetForApp(versionInfo);
        const [update, { policy, policyDelivery }] = await Promise.all([
          checkForAppUpdate(updateTarget.target),
          readPolicyForCheck(versionInfo.version, updateTarget),
        ]);
        // 服务端把这一版设成只提示：应用内不下载不安装，就算清单里还带着安装包也不用。
        const notifyVersion = notifyOnlyVersion(policy);
        const belowFloor = !notifyVersion && belowFloorWithoutPackage(policy, Boolean(update));
        const downloadPageUrl = policy?.downloadPageUrl ?? UPDATE_DOWNLOAD_PAGE_URL;
        // 放在网络请求之后读：后台下载可能正好在这次检查期间下完，要读到它。只提示的版本用不到安装包，不读。
        const stagedVersion =
          update && !notifyVersion ? await readStagedVersion(get().readyVersion) : null;
        const targetVersion = notifyVersion ?? update?.version ?? null;
        const delivery = targetVersion
          ? deliveryForVersion(policyDelivery, targetVersion)
          : NO_UPDATE_DELIVERY;
        // 检查期间用户已开始下载 / 安装（或状态被 reset）：这次结果作废，不能动正在用的句柄。
        if (get().status !== "checking") {
          await closeUpdateHandle(update);
          return get().status;
        }

        if (notifyVersion || belowFloor) {
          // 之前下好的安装包也不再用：就绪状态清掉，退出时静默安装的登记随之解除。
          await closeUpdateHandle(update);
          await closePendingUpdate();
          set({
            status: "available",
            currentVersion: versionInfo.version,
            // 低于底线时 DAB 可能不带版本号，弹窗只显示当前版本。
            latestVersion: notifyVersion ?? policy?.latestVersion ?? null,
            releaseNotes: policy?.releaseNotes || null,
            ...releaseImagesFromCheck(policy, get().modalOpen),
            canDownload: true,
            // 没有安装包可装，锁住界面用户只能干等：只提示的版本不按强制更新处理。
            forceUpdate: false,
            updateMode: UPDATE_MODE.NOTIFY,
            downloadPageUrl,
            silentInstall: false,
            // 低于底线不受放量限制：每台都要提示。
            inRollout: belowFloor || delivery.inRollout,
            readyVersion: null,
          });
          return "available";
        }

        if (!update) {
          await closePendingUpdate();
          releaseImagesGeneration++;
          set({
            status: "upToDate",
            currentVersion: versionInfo.version,
            latestVersion: versionInfo.version,
            releaseNotes: null,
            releaseImages: [],
            releaseImagesState: "stale",
            canDownload: false,
            forceUpdate: false,
            updateMode: UPDATE_MODE.IN_APP,
            downloadPageUrl,
            ...NO_UPDATE_DELIVERY,
            readyVersion: null,
            modalOpen: false,
            presentPending: false,
          });
          return "upToDate";
        }

        const forceUpdate =
          policy?.updateAvailable === true &&
          policy.forceUpdate &&
          (policy.latestVersion === null || policy.latestVersion === update.version);
        await closePendingUpdate();
        setPendingUpdate(update);
        // 宿主已经下好这个版本的安装包（本窗口或别的窗口发起的，窗口重载前下的也算）：直接就绪。
        // 宿主那份是别的版本时不算，等后台下载把它换掉。
        const packageReady = stagedVersion === update.version;
        const status: UpdateStatus = packageReady ? "ready" : "available";
        set({
          status,
          // 应用自身命令是运行中二进制版本的真相源；不要采用 updater handle
          // 中可能受旧 dev 配置缓存影响的 currentVersion。
          currentVersion: versionInfo.version,
          latestVersion: update.version,
          releaseNotes: update.body || policy?.releaseNotes || null,
          ...releaseImagesFromCheck(policy, get().modalOpen),
          canDownload: true,
          forceUpdate,
          updateMode: UPDATE_MODE.IN_APP,
          downloadPageUrl,
          ...delivery,
          readyVersion: packageReady ? update.version : null,
        });
        return status;
      } catch (error) {
        if (get().status !== "checking") return get().status;
        const message = error instanceof Error ? error.message : String(error);
        const resting = restingStatusAfterFailedCheck(previousStatus, get().readyVersion);
        // 手动检查失败要让用户看到；但安装包已就绪时保留「已就绪」，不让一次失败的检查把它盖掉。
        if (trigger === "manual" && resting !== "ready") {
          set({ status: "error", error: message });
          return "error";
        }
        set({ status: resting, error: null });
        logger.warn(`检查更新失败（不阻断使用）: ${message}`);
        return resting;
      }
    },

    openDownloadPage: async () => {
      if (get().updateMode !== UPDATE_MODE.NOTIFY) return;
      try {
        await openExternal(get().downloadPageUrl);
      } catch (error) {
        // 窗口留着，用户可以再点一次。
        logger.warn(`打开更新下载页失败: ${String(error)}`);
        return;
      }
      get().closeModal();
    },

    openDownloadSiteAfterFailure: async () => {
      if (get().status !== "error") return;
      try {
        await openExternal(get().downloadPageUrl);
      } catch (error) {
        logger.warn(`应用内更新失败后打开官网失败: ${String(error)}`);
      }
    },

    reset: () => {
      void closePendingUpdate();
      releaseImagesGeneration++;
      set(EMPTY_STATE);
    },
  };
});
