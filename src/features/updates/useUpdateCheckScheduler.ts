import { useEffect } from "react";

import { UPDATE_MODE } from "../../api/updatePolicyConstants";
import { logger } from "../../platform/log";
import { isUpdaterEnabled } from "../../platform/updater";
import { isMainWindow } from "../../platform/windowIdentity";
import { useSystemReminderStore } from "../system-reminders";
import { isAutoUpdateEnabled, isBackgroundUpdateSupported } from "./autoUpdatePreference";
import { startExitInstallRegistration } from "./exitInstallRegistration";
import { useUpdateStore, type UpdateStatus } from "./updateStore";

/** 历史提醒卡片 id；发现更新后清理，避免旧会话残留。 */
export const UPDATE_REMINDER_ID = "desktop-update";
export const UPDATE_INITIAL_DELAY_MS = 0;
export const UPDATE_INTERVAL_MS = 60 * 60 * 1000;
export const UPDATE_JITTER_MS = 5 * 60 * 1000;

export function getNextUpdateDelay(random = Math.random): number {
  return UPDATE_INTERVAL_MS + Math.round((random() * 2 - 1) * UPDATE_JITTER_MS);
}

/** 一次检查之后怎么处理结果。 */
export const UPDATE_FOLLOW_UP = {
  /** 什么都不做：没有更新，或者已有别的入口在处理。 */
  NONE: "none",
  /** 弹更新模态窗（有前台任务时由模态窗自己延后）。 */
  PRESENT: "present",
  /** 不打扰用户，后台下载，下好后只在标题栏 / 关于页提示。 */
  BACKGROUND_DOWNLOAD: "background-download",
} as const;
export type UpdateFollowUp = (typeof UPDATE_FOLLOW_UP)[keyof typeof UPDATE_FOLLOW_UP];

export interface UpdateFollowUpInput {
  status: UpdateStatus;
  forceUpdate: boolean;
  modalOpen: boolean;
  autoUpdate: boolean;
  mainWindow: boolean;
  /** 本机有没有轮到这一版的放量。 */
  inRollout: boolean;
  /** 服务端把这一版设成只提示：应用内不下载不安装。 */
  notifyOnly: boolean;
  /**
   * 宿主能不能后台下载安装包（只有 Windows 能）。不传按能；macOS 传 false，
   * 不管「自动更新」开关的存值都按手动模式弹窗。
   */
  backgroundSupported?: boolean;
}

/**
 * 检查结果的分流规则：
 * - 强制更新一律弹窗（安装包已就绪时也弹，按钮变成「重启并更新」），不看放量。
 * - 没轮到放量：既不下载也不弹窗。这里只管自动检查，用户手动检查更新不经过这里，照常能更新。
 * - 只提示的版本：没有安装包可下，不看「自动更新」开关，一律弹窗引导去下载页；放量照样管它。
 * - 「自动更新」关：维持手动模式，弹窗。
 * - 宿主不支持后台下载（macOS）：同「自动更新」关，弹窗。
 * - 「自动更新」开：主窗口后台下载；其它窗口不重复下载也不弹窗，等主窗口下好。
 * - 弹窗已经开着：用户正在看，由他决定，不在背后另起下载。
 * - 已就绪且非强制：标题栏已有提示，不再打扰。
 */
export function decideUpdateFollowUp(input: UpdateFollowUpInput): UpdateFollowUp {
  if (input.status === "ready") {
    return input.forceUpdate ? UPDATE_FOLLOW_UP.PRESENT : UPDATE_FOLLOW_UP.NONE;
  }
  if (input.status !== "available") return UPDATE_FOLLOW_UP.NONE;
  if (input.forceUpdate) return UPDATE_FOLLOW_UP.PRESENT;
  if (!input.inRollout) return UPDATE_FOLLOW_UP.NONE;
  const manual = !input.autoUpdate || input.backgroundSupported === false;
  if (input.notifyOnly || manual) return UPDATE_FOLLOW_UP.PRESENT;
  if (input.modalOpen || !input.mainWindow) return UPDATE_FOLLOW_UP.NONE;
  return UPDATE_FOLLOW_UP.BACKGROUND_DOWNLOAD;
}

export async function checkAndFollowUp(trigger: "startup" | "periodic"): Promise<void> {
  const status = await useUpdateStore.getState().check(trigger);
  useSystemReminderStore.getState().dismiss(UPDATE_REMINDER_ID);
  const store = useUpdateStore.getState();
  const followUp = decideUpdateFollowUp({
    status,
    forceUpdate: store.forceUpdate,
    modalOpen: store.modalOpen,
    autoUpdate: isAutoUpdateEnabled(),
    mainWindow: isMainWindow(),
    inRollout: store.inRollout,
    notifyOnly: store.updateMode === UPDATE_MODE.NOTIFY,
    backgroundSupported: isBackgroundUpdateSupported(),
  });
  if (followUp === UPDATE_FOLLOW_UP.PRESENT) {
    store.requestPresent();
  } else if (followUp === UPDATE_FOLLOW_UP.BACKGROUND_DOWNLOAD) {
    // 不等下载结束：调度器照常排下一次检查。下载期间检查照常进行，store 不会重复发起下载。
    void store.downloadInBackground();
  }
}

/**
 * 每个对话窗口各跑一个调度器：启动后立即检查，随后每 1 小时 ±5 分钟检查。登录前后均可运行。
 * 主窗口同时把「退出时静默安装」的登记同步给宿主，和检查更新同起同停。
 */
export function useUpdateCheckScheduler(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || !isUpdaterEnabled()) return;
    // macOS 没有后台安装包，也就没有「退出时静默安装」可登记。
    const stopExitInstallRegistration = isBackgroundUpdateSupported()
      ? startExitInstallRegistration()
      : () => {};
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const schedule = (delay: number, trigger: "startup" | "periodic") => {
      timer = setTimeout(() => {
        void checkAndFollowUp(trigger)
          .catch((error) => logger.warn(`更新调度失败（不阻断使用）: ${String(error)}`))
          .finally(() => {
            if (!disposed) schedule(getNextUpdateDelay(), "periodic");
          });
      }, delay);
    };

    schedule(UPDATE_INITIAL_DELAY_MS, "startup");
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      stopExitInstallRegistration();
    };
  }, [enabled]);
}
