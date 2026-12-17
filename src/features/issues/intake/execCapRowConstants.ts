/**
 * 任务详情「运行命令」下拉行的界面常量：i18n key（`pages` 命名空间）、测试 id、图标尺寸、样式类。
 * wire 值在 execCapConstants；白名单期限相关的 key 在 allowlist/uiConstants。
 */
import type { ExecChoice, ExecDefaultReason } from "../../../generated/commands";
import type { SettingsTab } from "../../settings/navigation";
import { EXEC_CHOICE, EXEC_DEFAULT_REASON } from "./execCapConstants";

/** 「管理默认规则」去设置的哪一页（Agent › 安全，里面有「运行命令的默认规则」）。 */
export const EXEC_CAP_RULES_TAB: SettingsTab = "agent.safety";

/** 菜单里两个选项的顺序。 */
export const EXEC_CAP_CHOICES: readonly ExecChoice[] = [EXEC_CHOICE.allow, EXEC_CHOICE.deny];

export const EXEC_CAP_ROW_KEY = {
  label: "issues.detail.execCap.label",
  /** 菜单里「默认值」三个字；宿主没给原因时来源小字也只写这三个字。 */
  defaultLabel: "issues.detail.execCap.default",
  noteManual: "issues.detail.execCap.note.manual",
  noteDefault: "issues.detail.execCap.note.default",
  noteLapsed: "issues.detail.execCap.note.lapsed",
  noteUnknown: "issues.detail.execCap.note.unknown",
  /** 来源小字里「白名单」带期限的写法。 */
  sourceAllowlistedTerm: "issues.detail.execCap.source.allowlistedTerm",
  rejoin: "issues.detail.execCap.rejoin",
  recheck: "issues.detail.execCap.recheck",
  reset: "issues.detail.execCap.reset",
  rules: "issues.detail.execCap.rules",
  /** 派发人名字取不到时的称呼。 */
  assigner: "issues.detail.execCap.assigner",
  allowlistAddTitle: "issues.detail.execCap.allowlist.addTitle",
  allowlistRejoinTitle: "issues.detail.execCap.allowlist.rejoinTitle",
  allowlistAdd: "issues.detail.execCap.allowlist.add",
  allowlistTerm: "issues.detail.execCap.allowlist.term",
  allowlistRemove: "issues.detail.execCap.allowlist.remove",
} as const;

export const EXEC_CAP_VALUE_KEY = {
  [EXEC_CHOICE.allow]: "issues.detail.execCap.value.allow",
  [EXEC_CHOICE.deny]: "issues.detail.execCap.value.deny",
} as const satisfies Record<ExecChoice, string>;

/** 菜单里每个选项下面的一行说明。 */
export const EXEC_CAP_OPTION_DESC_KEY = {
  [EXEC_CHOICE.allow]: "issues.detail.execCap.option.allowDesc",
  [EXEC_CHOICE.deny]: "issues.detail.execCap.option.denyDesc",
} as const satisfies Record<ExecChoice, string>;

/**
 * 来源小字「默认值 · …」里的短说法。已到期、上级关系未确认各有整句（`noteLapsed` / `noteUnknown`），
 * 不走这里。
 */
export const EXEC_CAP_SOURCE_KEY = {
  [EXEC_DEFAULT_REASON.verticalSuperior]: "issues.detail.execCap.source.verticalSuperior",
  [EXEC_DEFAULT_REASON.allowlisted]: "issues.detail.execCap.source.allowlisted",
  [EXEC_DEFAULT_REASON.notAllowlisted]: "issues.detail.execCap.source.notAllowlisted",
  [EXEC_DEFAULT_REASON.externalSource]: "issues.detail.execCap.source.externalSource",
} as const satisfies Partial<Record<ExecDefaultReason, string>>;

/** 菜单里默认值下面的一句原因；除外部来源外都带派发人名字（`name`）。 */
export const EXEC_CAP_WHY_KEY = {
  [EXEC_DEFAULT_REASON.verticalSuperior]: "issues.detail.execCap.why.verticalSuperior",
  [EXEC_DEFAULT_REASON.allowlisted]: "issues.detail.execCap.why.allowlisted",
  [EXEC_DEFAULT_REASON.notAllowlisted]: "issues.detail.execCap.why.notAllowlisted",
  [EXEC_DEFAULT_REASON.allowlistLapsed]: "issues.detail.execCap.why.allowlistLapsed",
  [EXEC_DEFAULT_REASON.externalSource]: "issues.detail.execCap.why.externalSource",
  [EXEC_DEFAULT_REASON.relationUnknown]: "issues.detail.execCap.why.relationUnknown",
} as const satisfies Record<ExecDefaultReason, string>;

/** 来源小字后面跟的动作：重新加入白名单（打开菜单）、重新确认上级关系（重查一次）。 */
export const EXEC_CAP_FOLLOW_UP = { rejoin: "rejoin", recheck: "recheck" } as const;
export type ExecCapFollowUp = (typeof EXEC_CAP_FOLLOW_UP)[keyof typeof EXEC_CAP_FOLLOW_UP];

/** 点菜单里一个选项要做的事：设手动值、清手动值（跟随默认）、什么都不用做。 */
export const EXEC_CAP_PICK = { choose: "choose", reset: "reset", none: "none" } as const;
export type ExecCapPick = (typeof EXEC_CAP_PICK)[keyof typeof EXEC_CAP_PICK];

/** 菜单里白名单那一块的形态：加入、到期后重新加入、已在名单（显示期限、可移出）。 */
export const EXEC_CAP_ALLOWLIST_MODE = { add: "add", rejoin: "rejoin", listed: "listed" } as const;
export type ExecCapAllowlistMode =
  (typeof EXEC_CAP_ALLOWLIST_MODE)[keyof typeof EXEC_CAP_ALLOWLIST_MODE];

export const EXEC_CAP_ROW_TEST_ID = {
  chip: "issue-exec-cap-chip",
  menu: "issue-exec-cap-menu",
  option: "issue-exec-cap-option",
  note: "issue-exec-cap-note",
  followUp: "issue-exec-cap-follow-up",
  reset: "issue-exec-cap-reset",
  rules: "issue-exec-cap-rules",
  allowlistAdd: "issue-exec-cap-allowlist-add",
  allowlistRemove: "issue-exec-cap-allowlist-remove",
  allowlistError: "issue-exec-cap-allowlist-error",
  error: "issue-exec-cap-error",
} as const;

export const EXEC_CAP_CHIP_ICON_SIZE = 14;
export const EXEC_CAP_OPTION_ICON_SIZE = 16;
export const EXEC_CAP_SMALL_ICON_SIZE = 12;

/** 详情右栏的一行「标签 + 值」，标签宽度与右栏其余行一致（`detail/detailConstants`）。 */
export const EXEC_CAP_ROW_CLASS = "flex items-start gap-3";
export const EXEC_CAP_ROW_LABEL_CLASS = "w-20 shrink-0 text-caption leading-7 text-fg-muted";
export const EXEC_CAP_LINE_CLASS = "flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1";
export const EXEC_CAP_NOTE_CLASS = "text-micro text-fg-subtle";
export const EXEC_CAP_TEXT_BUTTON_CLASS =
  "flex-none text-micro text-brand hover:underline disabled:cursor-not-allowed disabled:opacity-40";

export const EXEC_CAP_MENU_CLASS =
  "w-72 overflow-y-auto rounded-lg border border-line bg-surface-elevated text-caption text-fg shadow-xl";
export const EXEC_CAP_OPTION_LIST_CLASS = "p-1";
export const EXEC_CAP_OPTION_CLASS =
  "flex w-full items-start gap-2 rounded-md p-2 text-left text-fg-muted transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-60";
export const EXEC_CAP_OPTION_SELECTED_CLASS = "text-fg";
export const EXEC_CAP_OPTION_ICON_CLASS = "mt-0.5 flex-none";
export const EXEC_CAP_OPTION_BODY_CLASS = "flex min-w-0 flex-1 flex-col";
export const EXEC_CAP_OPTION_NAME_CLASS = "leading-5 text-fg-secondary";
export const EXEC_CAP_OPTION_NAME_SELECTED_CLASS = "font-medium leading-5 text-fg";
export const EXEC_CAP_OPTION_DESC_CLASS = "text-micro leading-4 text-fg-subtle";
export const EXEC_CAP_FOOT_CLASS = "border-t border-line px-3 py-2";
export const EXEC_CAP_DEFAULT_LINE_CLASS = "flex gap-2 text-micro leading-4 text-fg-muted";
export const EXEC_CAP_DEFAULT_VALUE_CLASS = "font-medium text-fg-secondary";
export const EXEC_CAP_WHY_CLASS = "text-micro leading-4 text-fg-subtle";
export const EXEC_CAP_LINKS_CLASS = "mt-2 flex items-center";
export const EXEC_CAP_ALERT_CLASS = "mt-2 break-words text-micro text-danger";

export const EXEC_CAP_ALLOWLIST_BOX_CLASS = "mt-2 border-t border-line pt-2";
export const EXEC_CAP_ALLOWLIST_TITLE_CLASS = "text-micro leading-4 text-fg-secondary";
export const EXEC_CAP_ALLOWLIST_ADD_CLASS =
  "mt-2 flex h-7 w-full items-center justify-center gap-1.5 rounded-lg border border-line text-caption text-fg transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40";
export const EXEC_CAP_ALLOWLIST_LISTED_CLASS =
  "mt-2 flex items-center gap-2 border-t border-line pt-2 text-micro leading-4 text-fg-muted";
