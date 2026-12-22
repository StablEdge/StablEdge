/**
 * macOS「合盖继续工作」（宿主 `lid_awake`，保护清单 §47）。
 *
 * 打开后由随 App 打包的后台助手关掉整机睡眠；用电池电量低于阈值、过热、StablEdge 退出时
 * 助手自己恢复睡眠。设置是本机级的（不分账号）。其它平台 `supported=false`，调用方不渲染入口。
 *
 * 查询失败按「不支持」处理：宁可不显示，也不给一个点了没反应的开关。
 */
import type {
  LidAwakeConfig,
  LidAwakeConfigPatch,
  LidAwakeState,
  LidAwakeStatus,
  LidHelperStatus,
} from "../generated/commands";
import { CMD } from "./commands";
import { invokeCmd, invokeCommand } from "./invoke";
import { logger } from "./log";

export type { LidAwakeConfig, LidAwakeState, LidAwakeStatus, LidHelperStatus };

export const LID_AWAKE_DEFAULT_THRESHOLD = 20;
/** 自定义阈值的范围（与宿主 `MAX_BATTERY_THRESHOLD` 一致；0 单独表示不限）。 */
export const LID_AWAKE_MIN_CUSTOM_THRESHOLD = 5;
export const LID_AWAKE_MAX_THRESHOLD = 95;

export const UNSUPPORTED_LID_AWAKE_STATUS: LidAwakeStatus = {
  supported: false,
  unsupportedReason: "not_macos",
  config: { enabled: false, batteryThreshold: LID_AWAKE_DEFAULT_THRESHOLD, thermalGuard: true },
  helper: "unavailable",
  state: "unsupported",
  hasBattery: false,
  batteryPercent: null,
  onAc: true,
};

export type LidAwakePatch = Partial<LidAwakeConfig>;

function toPatch(patch: LidAwakePatch): LidAwakeConfigPatch {
  return {
    enabled: patch.enabled ?? null,
    batteryThreshold: patch.batteryThreshold ?? null,
    thermalGuard: patch.thermalGuard ?? null,
  };
}

export async function getLidAwakeStatus(): Promise<LidAwakeStatus> {
  try {
    return await invokeCmd(CMD.LID_AWAKE_STATUS, {});
  } catch (e) {
    logger.warn("lid_awake_status failed:", e);
    return UNSUPPORTED_LID_AWAKE_STATUS;
  }
}

/** 改设置（只改传入的字段）；打开时宿主顺带登记后台助手。失败抛出，由调用方提示。 */
export function setLidAwake(patch: LidAwakePatch): Promise<LidAwakeStatus> {
  return invokeCmd(CMD.LID_AWAKE_SET, { patch: toPatch(patch) });
}

export function openLidAwakeLoginItems(): Promise<void> {
  return invokeCmd(CMD.LID_AWAKE_OPEN_LOGIN_ITEMS, {});
}

export function uninstallLidAwake(): Promise<LidAwakeStatus> {
  return invokeCmd(CMD.LID_AWAKE_UNINSTALL, {});
}

/** 菜单栏托盘勾选项；`label` 为空 = 不显示该项。 */
export function setLidAwakeTrayItem(item: {
  label: string;
  statusLine: string;
  checked: boolean;
}): Promise<void> {
  return invokeCommand<void>(CMD.WINDOW_MACOS_TRAY_LID, item);
}
