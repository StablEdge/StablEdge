import type { LidAwakeStatus } from "../../platform/lidAwake";

export const MAC_LID_TESTID = {
  TEASER: "mac-lid-teaser",
  STEP: "mac-lid-step",
  TOGGLE: "mac-lid-toggle",
  NEXT: "mac-lid-next",
  SKIP: "mac-lid-skip",
  DONE: "mac-lid-done",
  /** 开关已开、还没在系统设置里允许时，卡片里的「还差一步」一行与按钮。 */
  APPROVAL: "mac-lid-approval",
  APPROVAL_OPEN: "mac-lid-approval-open",
  /** 「还差一步」里折叠的「找不到？」说明与「再打开一次」（授权向导里才有）。 */
  APPROVAL_STUCK: "mac-lid-approval-stuck",
  APPROVAL_REOPEN: "mac-lid-approval-reopen",
  /** 向导里没打开时卡片下的一句提示。 */
  OFF_HINT: "mac-lid-off-hint",
  /** 设置页底部的「卸载后台助手」。 */
  UNINSTALL: "mac-lid-uninstall",
} as const;

/** 授权向导是否要有第 2 步：本机支持，或开发态（裸二进制，显示但不可用，便于看样子）。 */
export function lidWizardStepAvailable(status: LidAwakeStatus | null): boolean {
  return Boolean(status && (status.supported || status.unsupportedReason === "unbundled"));
}

/**
 * 登录后是否该单独弹合盖那一步：本机真的支持（开发态裸二进制不算）且还没开。`null` = 还在读。
 * 是否已处理过由调用方的偏好决定（见 mac-permissions/gate.ts）。
 */
export function lidPromptDue(status: LidAwakeStatus | null): boolean | null {
  if (!status) return null;
  return status.supported && (!status.config.enabled || status.state === "needs_approval");
}

/** 开关已开、但后台助手还没在系统设置里被允许：合盖其实没生效。 */
export function lidApprovalPending(status: LidAwakeStatus | null): boolean {
  return Boolean(status?.supported && status.config.enabled && status.state === "needs_approval");
}

/**
 * 向导里合盖那一页处理过（跳过 / 已生效后完成）记 "1"，之后不再为合盖单独自动弹。
 * 还没允许时点「稍后再说」/ 关掉不记；设置里「卸载」助手后清掉（记 "0"），下次登录再弹（用户定方案 A）。
 * 键名沿用 mac-permissions 前缀，已有用户的值不变。
 */
export const PREF_KEY_MAC_LID_PROMPT_SETTLED = "macPermissions.lidPromptSettled";
