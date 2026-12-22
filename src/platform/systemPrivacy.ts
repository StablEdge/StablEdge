/**
 * 本电脑模式在 macOS 上需要的系统隐私权限（辅助功能 / 屏幕录制）。
 *
 * 产品层「本电脑模式」授权只让 Worker 跳出沙箱；模拟键鼠、读控件树、截屏还需要
 * macOS 的 TCC 授权，记在 StablEdge 名下（Worker 与其原生宿主都是本应用子进程）。
 * Windows 没有对应开关，宿主返回 `unsupported`。
 *
 * 查询失败按 `unsupported` 处理：宁可不提示，也不误导用户去开一个已经开着的开关。
 */
import type {
  SystemPrivacyKind,
  SystemPrivacyState,
  SystemPrivacyStatus,
} from "../generated/commands";
import { CMD } from "./commands";
import { invokeCmd } from "./invoke";
import { logger } from "./log";

export type { SystemPrivacyKind, SystemPrivacyState, SystemPrivacyStatus };

/** 可选「让 Agent 操作这些 App」的自动化授权项（按向导里的展示顺序）。 */
export const APP_AUTOMATION_KINDS = [
  "photos",
  "calendar",
  "reminders",
  "contacts",
  "notes",
  "mail",
  "finder",
] as const satisfies readonly SystemPrivacyKind[];

export const UNSUPPORTED_PRIVACY_STATUS: SystemPrivacyStatus = {
  accessibility: "unsupported",
  screen_recording: "unsupported",
  files: "unsupported",
  automation: "unsupported",
  full_disk_access: "unsupported",
  icloud_drive: "unsupported",
  photos: "unsupported",
  calendar: "unsupported",
  reminders: "unsupported",
  contacts: "unsupported",
  notes: "unsupported",
  mail: "unsupported",
  finder: "unsupported",
  microphone: "unsupported",
};

export async function getSystemPrivacyStatus(): Promise<SystemPrivacyStatus> {
  try {
    return await invokeCmd(CMD.SYSTEM_PRIVACY_STATUS, {});
  } catch (e) {
    logger.warn("system_privacy_status failed:", e);
    return UNSUPPORTED_PRIVACY_STATUS;
  }
}

/** 触发系统授权框；返回的是调用当下的状态，用户在系统设置里勾选后需重新查询。 */
export async function requestSystemPrivacy(kind: SystemPrivacyKind): Promise<SystemPrivacyStatus> {
  try {
    return await invokeCmd(CMD.SYSTEM_PRIVACY_REQUEST, { kind });
  } catch (e) {
    logger.warn("system_privacy_request failed:", e);
    return getSystemPrivacyStatus();
  }
}

export async function openSystemPrivacySettings(kind: SystemPrivacyKind): Promise<void> {
  try {
    await invokeCmd(CMD.SYSTEM_PRIVACY_OPEN_SETTINGS, { kind });
  } catch (e) {
    logger.warn("system_privacy_open_settings failed:", e);
  }
}

export function needsSystemPrivacy(status: SystemPrivacyStatus): boolean {
  return status.accessibility === "not_granted" || status.screen_recording === "not_granted";
}

type LocalModeGrantedListener = (pluginId: string) => void;
const localModeListeners = new Set<LocalModeGrantedListener>();

/**
 * 「本电脑模式」授予成功的信号。授予入口有多处（启用插件时的确认框、插件详情、
 * Worker 管理页），都经 `grantWorkerPolicy`；由它广播，引导弹窗只在一处订阅。
 */
export function notifyLocalModeGranted(pluginId: string): void {
  for (const listener of localModeListeners) listener(pluginId);
}

export function onLocalModeGranted(listener: LocalModeGrantedListener): () => void {
  localModeListeners.add(listener);
  return () => {
    localModeListeners.delete(listener);
  };
}
