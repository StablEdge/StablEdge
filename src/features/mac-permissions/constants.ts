/**
 * macOS 全量授权向导 — 偏好键与 testid（单一来源）。
 * UI 文案见 `settings` i18n namespace 的 `macPermissions.*`。
 */

/** 上次自动弹出向导时的应用版本（每个版本最多自动弹一次）。 */
export const PREF_KEY_MAC_PERMISSIONS_PROMPTED_VERSION = "macPermissions.promptedVersion";

/** 合盖那一页是否处理过（保护清单 §47），定义在 mac-lid：卸载助手时要清掉它。 */
export { PREF_KEY_MAC_LID_PROMPT_SETTLED } from "../mac-lid/constants";

export const MAC_PERMISSIONS_TESTID = {
  MODAL: "mac-permissions-modal",
  GRANT_ALL: "mac-permissions-grant-all",
  GRANT_APPS: "mac-permissions-grant-apps",
  DISMISS: "mac-permissions-dismiss",
  OPEN_WIZARD: "mac-permissions-open-wizard",
  row: (id: string) => `mac-permissions-row-${id}`,
  action: (id: string) => `mac-permissions-action-${id}`,
} as const;
