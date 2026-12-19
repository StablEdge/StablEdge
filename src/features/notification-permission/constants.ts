/**
 * 系统通知授权引导 — 偏好键与 testid（单一来源）。
 * UI 文案见 `settings` i18n namespace 的 `system.notification.*`。
 */

/** 已经就通知授权提示过用户（值 `"1"` = 不再自动弹出）。 */
export const PREF_KEY_NOTIFICATION_PROMPTED = "notification.permission.prompted";
/** 提示时间 ISO 字符串（审计用，与 usage-intro 的 completedAt 同形）。 */
export const PREF_KEY_NOTIFICATION_PROMPTED_AT = "notification.permission.promptedAt";

export const NOTIFICATION_PERMISSION_TESTID = {
  MODAL: "notification-permission-modal",
  CARD: "notification-permission-card",
  ENABLE: "notification-permission-enable",
  OPEN_SETTINGS: "notification-permission-open-settings",
  DISMISS: "notification-permission-dismiss",
} as const;
