/**
 * 派发白名单界面的常量：i18n key（`pages` 命名空间）、测试 id、样式类。
 * 名单（设置页）与「加入白名单」的期限选择（设置页、任务详情）共用。
 */
import { ALLOWLIST_FAILURE, ALLOWLIST_REMAINING, type AllowlistFailure } from "./constants";

export const ALLOWLIST_KEY = {
  add: "issues.allowlist.add",
  search: "issues.allowlist.search",
  noCandidate: "issues.allowlist.noCandidate",
  /** 搜索失败的提示与负责人弹出层同一句。 */
  searchFailed: "issues.assigneePop.colleagueSearchFailed",
  pickTerm: "issues.allowlist.pickTerm",
  back: "issues.allowlist.back",
  termGroup: "issues.allowlist.term.group",
  termForever: "issues.allowlist.term.forever",
  termDays: "issues.allowlist.term.days",
  termCustom: "issues.allowlist.term.custom",
  /** 期限单选里日期框的名字和旁边的一句要求。 */
  termCustomDate: "issues.allowlist.term.customDate",
  termCustomHint: "issues.allowlist.term.customHint",
  renew: "issues.allowlist.renew",
  renewFor: "issues.allowlist.renewFor",
  removeFor: "issues.allowlist.removeFor",
  loading: "issues.allowlist.loading",
  loadFailed: "issues.allowlist.loadFailed",
  retry: "issues.allowlist.retry",
  full: "issues.allowlist.full",
} as const;

type RemainingKind = (typeof ALLOWLIST_REMAINING)[keyof typeof ALLOWLIST_REMAINING];

export const ALLOWLIST_REMAINING_KEY = {
  [ALLOWLIST_REMAINING.forever]: "issues.allowlist.left.forever",
  [ALLOWLIST_REMAINING.days]: "issues.allowlist.left.days",
  [ALLOWLIST_REMAINING.today]: "issues.allowlist.left.today",
  [ALLOWLIST_REMAINING.expired]: "issues.allowlist.left.expired",
  [ALLOWLIST_REMAINING.gone]: "issues.allowlist.left.gone",
} as const satisfies Record<RemainingKind, string>;

export const ALLOWLIST_FAILURE_KEY = {
  [ALLOWLIST_FAILURE.expiresInvalid]: "issues.allowlist.fail.expiresInvalid",
  [ALLOWLIST_FAILURE.self]: "issues.allowlist.fail.self",
  [ALLOWLIST_FAILURE.notMember]: "issues.allowlist.fail.notMember",
  [ALLOWLIST_FAILURE.full]: "issues.allowlist.fail.full",
  [ALLOWLIST_FAILURE.offline]: "issues.allowlist.fail.offline",
  [ALLOWLIST_FAILURE.rejected]: "issues.allowlist.fail.rejected",
  [ALLOWLIST_FAILURE.invalidUser]: "issues.allowlist.fail.invalidUser",
  [ALLOWLIST_FAILURE.unknown]: "issues.allowlist.fail.unknown",
} as const satisfies Record<AllowlistFailure, string>;

export const ALLOWLIST_TEST_ID = {
  people: "allowlist-people",
  person: "allowlist-person",
  add: "allowlist-add",
  candidate: "allowlist-candidate",
  error: "allowlist-error",
  term: "allowlist-term",
  termDate: "allowlist-term-date",
} as const;

/** 只关面板、不连带关外层弹窗的按键。 */
export const ALLOWLIST_CLOSE_KEY = "Escape";

export const ALLOWLIST_POPOVER_OFFSET = 6;
export const ALLOWLIST_ICON_SIZE = 12;

export const ALLOWLIST_PEOPLE_CLASS = "mt-2 flex flex-wrap items-center gap-2";
export const ALLOWLIST_PERSON_CLASS =
  "inline-flex h-6 max-w-full items-center gap-1.5 rounded-full bg-surface-hover pl-1 pr-1 text-caption text-fg";
export const ALLOWLIST_AVATAR_CLASS =
  "flex h-5 w-5 flex-none items-center justify-center rounded-full bg-surface-active text-micro font-medium text-fg-secondary";
export const ALLOWLIST_REMAINING_CLASS = "flex-none text-micro text-fg-subtle";
export const ALLOWLIST_RENEW_CLASS =
  "flex-none px-0.5 text-micro text-info hover:underline disabled:cursor-not-allowed disabled:opacity-40";
export const ALLOWLIST_ICON_BUTTON_CLASS =
  "inline-flex h-4 w-4 flex-none items-center justify-center rounded-full text-fg-subtle transition-colors hover:bg-surface-active hover:text-fg disabled:cursor-not-allowed disabled:opacity-40";
export const ALLOWLIST_ADD_CLASS =
  "inline-flex h-6 items-center gap-1 rounded-full border border-dashed border-line px-2 text-caption text-fg-muted transition-colors hover:border-line-strong hover:text-fg disabled:cursor-not-allowed disabled:opacity-40";
export const ALLOWLIST_NOTE_CLASS = "mt-2 text-caption text-fg-muted";
export const ALLOWLIST_LINK_CLASS = "flex-none text-caption text-brand hover:underline";
export const ALLOWLIST_RENEW_PANEL_CLASS =
  "w-56 rounded-lg border border-line bg-surface-elevated p-1.5 text-body text-fg shadow-xl";
export const ALLOWLIST_PANEL_TITLE_CLASS =
  "flex items-center gap-1 px-1 pb-1 text-caption text-fg-secondary";
export const ALLOWLIST_CUSTOM_LABEL_CLASS = "block px-2 pb-0.5 pt-1.5 text-micro text-fg-subtle";
/** 期限单选（任务详情「运行命令」下拉里的加入白名单）：一行小按钮，选自己选日期时下面多一行日期框。 */
export const ALLOWLIST_TERMS_CLASS = "mt-2 flex flex-wrap items-center gap-1";
export const ALLOWLIST_TERMS_LABEL_CLASS = "mr-0.5 flex-none text-micro text-fg-muted";
export const ALLOWLIST_TERM_RADIO_CLASS =
  "h-6 whitespace-nowrap rounded-md border border-line px-1.5 text-micro text-fg-muted transition-colors hover:text-fg disabled:cursor-not-allowed disabled:opacity-40";
export const ALLOWLIST_TERM_RADIO_CHECKED_CLASS =
  "h-6 whitespace-nowrap rounded-md border border-brand-400 px-1.5 text-micro text-fg disabled:cursor-not-allowed disabled:opacity-40";
export const ALLOWLIST_TERM_DATE_ROW_CLASS =
  "mt-2 flex items-center gap-2 text-micro text-fg-subtle";
export const ALLOWLIST_TERM_DATE_CLASS =
  "h-6 rounded-md border border-line bg-transparent px-1.5 text-micro text-fg outline-none focus:border-brand-400";
