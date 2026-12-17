/**
 * 派发白名单（同步域 `dispatch_prefs`）的前端常量：域名、宿主错误码、失败原因与条目状态的取值。
 * 命令契约在 `src/platform/syncCommands.ts`（`dispatch_allowlist_*`），错误码见 `docs/error-codes.md` §11.2.3。
 */

/** 宿主 `sync::constants::DOMAIN_DISPATCH_PREFS`：名单有变化时 `sync_domain_updated` 带这个域名。 */
export const DISPATCH_PREFS_SYNC_DOMAIN = "dispatch_prefs";

/** 宿主返回的错误码（`sync::dispatch_prefs::codes` 与 `sync::error`）。 */
export const ALLOWLIST_ERROR_CODE = {
  expiresInvalid: "DISPATCH_ALLOWLIST_EXPIRES_INVALID",
  self: "DISPATCH_ALLOWLIST_SELF",
  notMember: "DISPATCH_ALLOWLIST_NOT_MEMBER",
  full: "DISPATCH_ALLOWLIST_FULL",
  ubUnavailable: "SYNC_UB_UNAVAILABLE",
  ubRejected: "SYNC_UB_REJECTED",
} as const;

/** 写名单失败的原因，界面按它选提示；只有 `offline` 值得让人重试。 */
export const ALLOWLIST_FAILURE = {
  /** 到期时间不晚于当前。 */
  expiresInvalid: "expires_invalid",
  /** 加的是自己。 */
  self: "self",
  /** 对方不是本企业在职成员。 */
  notMember: "not_member",
  /** 名额已满（上限取名单的 `maxActive`）。 */
  full: "full",
  /** 连不上后端；白名单的写操作不进离线队列，联网后再试。 */
  offline: "offline",
  /** 后端拒绝（上面四种之外）。 */
  rejected: "rejected",
  /** 同事标识不是 32 位十六进制。 */
  invalidUser: "invalid_user",
  unknown: "unknown",
} as const;
export type AllowlistFailure = (typeof ALLOWLIST_FAILURE)[keyof typeof ALLOWLIST_FAILURE];

/** 名单里一条的状态；`left` 与 `expired` 都按不在名单处理，但仍占名额。 */
export const ALLOWLIST_ENTRY_STATUS = {
  valid: "valid",
  expired: "expired",
  /** 对方已不是本企业在职成员。 */
  left: "left",
} as const;
export type AllowlistEntryStatus =
  (typeof ALLOWLIST_ENTRY_STATUS)[keyof typeof ALLOWLIST_ENTRY_STATUS];

/** 到期时刻取到期日的本机 23:59:59。 */
export const EXPIRY_HOUR = 23;
export const EXPIRY_MINUTE = 59;
export const EXPIRY_SECOND = 59;

/** 加入或续期时能选的天数档；另有「不限期」和「自己选日期」两项。改档位只改这里。 */
export const ALLOWLIST_TERM_DAYS = [7, 30] as const;

/** 期限单选里天数档之外的两项：不限期、自己选日期。 */
export const ALLOWLIST_TERM_CHOICE = { forever: "forever", custom: "custom" } as const;
/** 期限单选选定的一项；数字是天数档。 */
export type AllowlistTermChoice =
  | (typeof ALLOWLIST_TERM_CHOICE)[keyof typeof ALLOWLIST_TERM_CHOICE]
  | (typeof ALLOWLIST_TERM_DAYS)[number];

/** 自己选到期日时最早能选哪一天：今天往后第几个日历日。 */
export const ALLOWLIST_CUSTOM_MIN_DAYS_AHEAD = 1;

export const MS_PER_DAY = 86_400_000;

/** 名单里一条还剩多久；`gone` 是对方已不是本企业在职成员。 */
export const ALLOWLIST_REMAINING = {
  forever: "forever",
  days: "days",
  /** 今天 23:59:59 到期。 */
  today: "today",
  expired: "expired",
  gone: "gone",
} as const;
