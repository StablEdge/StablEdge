/**
 * 新增提醒的出口（系统通知方案第 3 节；用户 12-09 定乙，盖掉 12-01 D1 的「前台改走应用内提示」）：
 * 一条事件只提醒一次，三条路选一条——
 *
 * | 情况 | 怎么提醒 |
 * |---|---|
 * | 本窗口有焦点，正在看那一处 | 不提醒 |
 * | 窗口在前台，没在看那一处，提示条在屏幕上 | 进提示条 |
 * | 其余（前台没在看、提示条不在；窗口不在前台或最小化） | 系统通知（宿主再过开关、免打扰、节流） |
 *
 * 宿主挡下（`dropped`：用户关了这一类或在免打扰里）时不改走提示条：用户关了就是关了，铃铛和
 * 角标照旧。各来源都是账号级的，只在主窗口提醒（每个窗口都算一遍会各提醒一次）。
 */
import {
  isNotifyShown,
  NOTIFY_OUTCOME,
  sendUnlessWatching,
  type DesktopNotifyTarget,
} from "../../platform/notification";
import { isMainWindow } from "../../platform/windowIdentity";
import type { ColleagueToastOptions } from "../collab/colleague-notify/toastOptions";
import { isStripOnScreen, isWatchingPlace, windowHasFocus, type NotifyPlace } from "./notifyPlaces";
import { useOsStripStore, type OsStripEntry } from "./osStripStore";

export const REMIND_ROUTE = {
  WATCHING: "watching",
  SYSTEM: "system",
  STRIP: "strip",
  /** 宿主挡下（开关、免打扰、去重）或发送失败。 */
  SKIPPED: "skipped",
} as const;
export type RemindRoute = (typeof REMIND_ROUTE)[keyof typeof REMIND_ROUTE];

export interface RemindRequest {
  place: NotifyPlace;
  title: string;
  body: string;
  target: DesktopNotifyTarget;
  /** 按统一规则生成（`colleagueToastOptions`），带 kind、topic、tag、去重键。 */
  options: ColleagueToastOptions;
  /**
   * 进提示条时的条目。不给的（新单本来就由待接受列表进提示条）提示条在屏幕上时这里什么都不做。
   */
  strip?: Omit<OsStripEntry, "target">;
}

export async function remindOnce(request: RemindRequest): Promise<RemindRoute> {
  if (isWatchingPlace(request.place)) return REMIND_ROUTE.WATCHING;
  if (windowHasFocus() && isStripOnScreen()) {
    if (request.strip) useOsStripStore.getState().put({ ...request.strip, target: request.target });
    return REMIND_ROUTE.STRIP;
  }
  const outcome = await sendUnlessWatching(
    request.title,
    request.body,
    request.target,
    request.options,
  );
  if (isNotifyShown(outcome)) return REMIND_ROUTE.SYSTEM;
  if (outcome === NOTIFY_OUTCOME.WATCHING) return REMIND_ROUTE.WATCHING;
  return REMIND_ROUTE.SKIPPED;
}

/** 只在主窗口提醒；别的窗口直接跳过。 */
export function shouldRemindHere(): boolean {
  return isMainWindow();
}
