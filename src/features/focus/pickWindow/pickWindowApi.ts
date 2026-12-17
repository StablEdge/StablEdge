/**
 * 专注选择小窗调宿主的三条命令（`docs/events.md` §2.19）。宿主按调用方 label 核对 `pickId`，
 * 交完结果宿主关窗，小窗自己不需要窗口权限。
 */
import type { FocusRegions } from "../../../generated/commands";
import { CMD, type ContractResult } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import type { PickedTarget } from "./pickWindowModel";

export type FocusPickBootstrap = ContractResult<typeof CMD.FOCUS_PICK_BOOTSTRAP>;

/** 取初始选择与要排除的进程、窗口；宿主随即把窗口标题换成 `title` 并显示窗口。 */
export function bootstrapFocusPick(pickId: string, title: string): Promise<FocusPickBootstrap> {
  return invokeCmd(CMD.FOCUS_PICK_BOOTSTRAP, { pickId, title });
}

/** 交回选择；返回 `false` = 这次选择已经结束（超时或被关掉）。 */
export function submitFocusPick(
  pickId: string,
  targets: PickedTarget[],
  regions: Record<string, FocusRegions>,
): Promise<boolean> {
  return invokeCmd(CMD.FOCUS_PICK_SUBMIT, { pickId, targets, regions });
}

export function cancelFocusPick(pickId: string): Promise<boolean> {
  return invokeCmd(CMD.FOCUS_PICK_CANCEL, { pickId });
}
