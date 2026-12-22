import type { NotificationAuthorization } from "../../platform/notification";

/** 主操作语义；`null` = 无事可做（已授权、或本平台不需要授权）。 */
export type NotificationPermissionAction = "request" | "openSettings" | null;

export interface NotificationPermissionCopy {
  /** 状态短标签的 i18n key。 */
  statusKey: string;
  /** 该状态下要对用户解释什么的 i18n key。 */
  hintKey: string;
  action: NotificationPermissionAction;
}

/**
 * 授权状态 → 文案与可做的操作（纯函数，便于单测）。
 *
 * 分支的关键是 `denied` 与 `not_determined` 要分开说：前者系统授权框不会再弹，只能
 * 引导去系统设置；后者点一下按钮就能拿到授权。把两者混成一句"请开启通知"会让已经
 * 拒绝过的用户反复点一个不再有反应的按钮。
 *
 * 全部 key 都在 `settings` namespace 的 `system.notification.*` 下。
 */
export function notificationPermissionCopy(
  authorization: NotificationAuthorization | null,
): NotificationPermissionCopy {
  switch (authorization) {
    case "authorized":
      return {
        statusKey: "system.notification.status.authorized",
        hintKey: "system.notification.hint.authorized",
        action: null,
      };
    case "denied":
      return {
        statusKey: "system.notification.status.denied",
        hintKey: "system.notification.hint.denied",
        action: "openSettings",
      };
    case "not_determined":
      return {
        statusKey: "system.notification.status.notDetermined",
        hintKey: "system.notification.hint.notDetermined",
        action: "request",
      };
    case "unsupported":
      // Windows 的 toast 不需要应用申请授权，但用户仍可能在系统设置里关掉了应用
      // 通知；查询失败也落在这一档。两种情况都该给一个能自己去看的入口。
      return {
        statusKey: "system.notification.status.unsupported",
        hintKey: "system.notification.hint.unsupported",
        action: "openSettings",
      };
    default:
      // 还没查到状态：先别给按钮，免得用户点到一个语义未定的操作。
      return {
        statusKey: "system.notification.status.checking",
        hintKey: "system.notification.hint.checking",
        action: null,
      };
  }
}
