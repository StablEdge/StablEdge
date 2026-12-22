/**
 * macOS 全量授权向导的弹出条件（纯函数，便于单测）。
 *
 * 每个账号每个版本最多自动弹一次：升级到新版本后、或新用户走完初始化向导后的首次进入主界面。
 * 全部已授权时不弹（同时记下版本，免得之后每次启动都查一遍）。Windows 不弹。
 *
 * 合盖继续工作（保护清单 §47，用户 11-17 定）：权限都齐、或本版本已弹过时，只要本机支持合盖、还没开
 * （或开了但助手还没被允许）、也没处理过合盖那一页，就单独弹合盖那一步——否则老用户和已授权的用户永远看不到它。
 */
import type { NotificationAuthorization } from "../../platform/notification";
import type { SystemPrivacyStatus } from "../../platform/systemPrivacy";

export interface MacPermissionsGateInput {
  macOS: boolean;
  prefsLoaded: boolean;
  setupCompleted: boolean;
  /** 偏好里记着的「上次弹过向导的版本」；没弹过为空。 */
  promptedVersion: string | undefined;
  /** 当前应用版本；没取到时为 `null`（不弹）。 */
  appVersion: string | null;
  notification: NotificationAuthorization | null;
  privacy: SystemPrivacyStatus | null;
  /** 合盖那一页已处理过（偏好里记着）。 */
  lidSettled: boolean;
  /** 本机支持合盖且还没开 / 还没被允许；`null` = 状态还没查到。见 `lidPromptDue`。 */
  lidPromptDue: boolean | null;
  /** 首次使用导览还占着屏幕（见 `introBusy.ts`）：等它收起再弹，免得模态框盖住导览（保护清单 §98）。 */
  introBusy?: boolean;
}

export type MacPermissionsGateDecision = "wait" | "skip" | "mark" | "open" | "open-lid";

/** 仍需用户处理的权限项：未授权，或状态未知（文件夹访问在请求前查不到）。 */
export function hasPendingMacPermission(
  notification: NotificationAuthorization | null,
  privacy: SystemPrivacyStatus | null,
): boolean {
  if (notification === "not_determined" || notification === "denied") return true;
  if (!privacy) return false;
  // 自动化取决于浏览器是否在运行（`unavailable`），不单独作为弹窗理由；iCloud 云盘没开时是
  // `unavailable`，同样不算。可选的 App 自动化（照片 / 日历 …）与麦克风（语音输入，听写开麦时
  // 宿主会自己请求）不触发自动弹窗。
  return (
    privacy.accessibility === "not_granted" ||
    privacy.screen_recording === "not_granted" ||
    privacy.files === "not_granted" ||
    privacy.files === "unknown" ||
    privacy.icloud_drive === "not_granted" ||
    privacy.icloud_drive === "unknown" ||
    privacy.automation === "not_granted"
  );
}

/**
 * - `wait`：条件还没齐（偏好 / 版本 / 授权状态还没查到）。
 * - `skip`：不是 macOS、没走完初始化、本版本已弹过。
 * - `mark`：全部已授权，记下版本、不弹。
 * - `open`：弹向导（从第 1 步授权开始）。
 * - `open-lid`：只弹合盖那一步。
 */
export function decideMacPermissionsPrompt(
  input: MacPermissionsGateInput,
): MacPermissionsGateDecision {
  if (!input.macOS) return "skip";
  if (!input.prefsLoaded || input.appVersion === null) return "wait";
  if (!input.setupCompleted) return "skip";
  if (input.introBusy) return "wait";
  const versionDue = input.promptedVersion !== input.appVersion;
  if (versionDue) {
    if (input.notification === null || input.privacy === null) return "wait";
    if (hasPendingMacPermission(input.notification, input.privacy)) return "open";
  }
  if (!input.lidSettled) {
    if (input.lidPromptDue === null) return "wait";
    if (input.lidPromptDue) return "open-lid";
  }
  return versionDue ? "mark" : "skip";
}
