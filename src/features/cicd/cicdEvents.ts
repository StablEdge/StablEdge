/**
 * 订阅宿主 CI/CD 事件（docs/events.md §2.23 / §2.24）：
 * - `cicd_run_updated`（广播）：刷新缓存；运行进入终态时发一次桌面通知（宿主按去重键只弹一张）。
 * - `cicd_download_progress`（只发给发起窗口）：更新产物下载进度。
 */
import { useEffect } from "react";
import type { CicdDownloadProgress, CicdRunUpdate } from "../../generated/commands";
import { tWorkspace } from "../../i18n";
import { EVENT } from "../../platform/events";
import { listenHostEvent, listenHostEventInWindow } from "../../platform/listen";
import { logger } from "../../platform/log";
import {
  DESKTOP_NOTIFY_KIND,
  sendDesktopNotification,
  threadNotifyTarget,
} from "../../platform/notification";
import { NOTIFY_TOPIC } from "../os-notify/osNotifyConstants";
import { notifyDedupeKey, shouldNotify } from "./cicdLogic";
import { useCicdStore } from "./cicdStore";

export function handleRunUpdate(update: CicdRunUpdate): void {
  useCicdStore.getState().applyUpdate(update);
  const run = update.run;
  if (!run || !shouldNotify(update)) return;
  const title = tWorkspace(`cicd.notify.${run.state}`, { name: run.name });
  const body = [run.branch, run.commit.slice(0, 8)].filter(Boolean).join(" · ");
  const target = update.threadId ? threadNotifyTarget(update.threadId) : undefined;
  void sendDesktopNotification(title, body, target, {
    kind: DESKTOP_NOTIFY_KIND.INFO,
    dedupeKey: notifyDedupeKey(update),
    topic: NOTIFY_TOPIC.TASK,
  });
}

export function handleDownloadProgress(progress: CicdDownloadProgress): void {
  useCicdStore.getState().setDownloadProgress(progress.artifactId, {
    receivedBytes: progress.receivedBytes,
    totalBytes: progress.totalBytes,
    ...(progress.path ? { path: progress.path } : {}),
    ...(progress.done ? { done: true } : {}),
  });
}

/** 挂在状态栏上：窗口存活期间订阅一次。 */
export function useCicdEvents(): void {
  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const keep = (fn: () => void) => {
      if (disposed) fn();
      else unlisteners.push(fn);
    };
    listenHostEvent(EVENT.HOST.CICD_RUN_UPDATED, (event) => handleRunUpdate(event.payload))
      .then(keep)
      .catch((error: unknown) => logger.warn("[cicd] 订阅 cicd_run_updated 失败:", error));
    // 取当前窗口在非 Tauri 环境（测试、浏览器预览）会同步抛错：放进 then 里转成可捕获的拒绝。
    Promise.resolve()
      .then(() =>
        listenHostEventInWindow(EVENT.HOST.CICD_DOWNLOAD_PROGRESS, (event) =>
          handleDownloadProgress(event.payload),
        ),
      )
      .then(keep)
      .catch((error: unknown) => logger.warn("[cicd] 订阅 cicd_download_progress 失败:", error));
    return () => {
      disposed = true;
      for (const fn of unlisteners) fn();
    };
  }, []);
}
