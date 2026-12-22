import type { NotificationAuthorization } from "../../platform/notification";

export interface NotificationPromptGateInput {
  /** UI 偏好已 load（否则读不到"是否提示过"，会重复打扰）。 */
  prefsLoaded: boolean;
  /** 已走完初始化向导。新用户在向导里已经问过一次，不该再弹。 */
  setupCompleted: boolean;
  /** 偏好里记着提示过了。 */
  alreadyPrompted: boolean;
  /** 已查到的系统授权状态；未查到时传 `null`。 */
  authorization: NotificationAuthorization | null;
}

/**
 * 是否该给老用户弹通知授权引导（纯函数，便于单测）。
 *
 * 只对「还有救」的两种状态提示：
 * - `not_determined`：系统授权框还没弹过，点一下就能拿到授权；
 * - `denied`：框不会再弹了，但可以引导去系统设置——用户此刻正因为收不到通知而困惑，
 *   告诉他原因比沉默更有价值。
 *
 * `authorized` 无需打扰；`unsupported`（Windows、查不到状态）不提示，免得让用户去
 * 开一个根本不存在的开关。
 */
export function shouldPromptNotificationPermission(input: NotificationPromptGateInput): boolean {
  if (!input.prefsLoaded || !input.setupCompleted || input.alreadyPrompted) return false;
  return input.authorization === "not_determined" || input.authorization === "denied";
}
