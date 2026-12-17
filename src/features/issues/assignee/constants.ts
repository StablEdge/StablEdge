/**
 * 负责人 / 验收人弹出层（Q175 ③a ⑤）的常量。任务域的 `issues/constants.ts` 已超行数上限，
 * 弹出层相关的都放这里。
 */

import { BUILD_CAPS } from "../../../platform/buildFlavor";

/**
 * 「同事」分组总开关（Q175-D6）：0.4.5 起默认打开（Q227，用户 11-05 拍板），与宿主 `COLLEAGUE_TASK_ENABLED` 同值。
 * 没有 UB 服务的形态（StablEdge Me）没有同事：一并关掉同事任务拉取、同步和派发规则里的同事部分。
 */
export const COLLEAGUE_ASSIGN_ENABLED = BUILD_CAPS.UB_SERVICES;

/** 弹出层的三组：我的 Agent / 我自己 / 同事（顺序即显示顺序，与 v3 设计稿一致）。 */
export const PICKER_GROUPS = ["agent", "self", "colleague"] as const;
export type PickerGroupKey = (typeof PICKER_GROUPS)[number];

/** 选项 id：新开对话、本人、人工验收是固定 id，已有对话用前缀 + 对话 id。 */
export const PICKER_OPTION_ID = {
  newThread: "new-thread",
  self: "self",
  human: "human",
} as const;
export const PICKER_THREAD_ID_PREFIX = "thread:";
/** 「同事」组选项 id 的前缀（后接 UB user_uuid；Q175-D6，开关打开才出现）。 */
export const PICKER_COLLEAGUE_ID_PREFIX = "colleague:";

/** 不搜索时最多列出的已有对话数；更多的靠搜索找到。 */
export const PICKER_THREAD_LIMIT = 30;

/** 键盘操作用到的按键。 */
export const PICKER_KEYS = {
  next: "ArrowDown",
  prev: "ArrowUp",
  pick: "Enter",
  close: "Escape",
  first: "Home",
  last: "End",
} as const;

/** 面板与 chip 的样式（语义 token，明暗随主题变量切换）。 */
export const PICKER_PANEL_CLASS =
  "w-72 overflow-y-auto rounded-lg border border-line bg-surface-elevated p-1.5 text-body text-fg shadow-xl";
export const PICKER_SEARCH_CLASS =
  "mb-1 w-full rounded-md border border-line bg-surface px-2 py-1 text-caption text-fg outline-none placeholder:text-fg-subtle focus:border-brand-400";
export const PICKER_GROUP_TITLE_CLASS = "px-2 pb-0.5 pt-1.5 text-micro text-fg-subtle";
export const PICKER_OPTION_CLASS =
  "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-caption text-fg-secondary";
export const PICKER_OPTION_ACTIVE_CLASS = "bg-surface-hover text-fg";
export const PICKER_OPTION_SELECTED_CLASS = "font-medium text-fg";
export const PICKER_OPTION_HINT_CLASS = "ml-auto shrink-0 text-micro text-fg-subtle";
export const PICKER_EMPTY_CLASS = "px-2 py-2 text-caption text-fg-muted";
/** 分组内的错误提示（如同事搜索失败）。 */
export const PICKER_ALERT_CLASS = "px-2 pb-1 text-micro text-danger";
/**
 * chip 与同行的「优先级 / 类型」下拉同一套可交互口径：抬升底色 + 语义描边 + 正常字色，
 * 悬停加深底色并提亮描边，键盘聚焦用品牌色描边 + 焦点环；只有真正 disabled 时才退回灰底灰字
 * （`group` 供键名部分写 `group-disabled:`，按钮自身是 group 根节点）。
 */
export const CHIP_CLASS =
  "group inline-flex h-7 max-w-full items-center gap-1.5 rounded-md border border-line bg-surface-elevated px-2.5 text-caption text-fg transition-colors hover:border-line-strong hover:bg-surface-hover focus:outline-none focus-visible:border-brand-400 focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed disabled:border-line disabled:bg-surface-hover disabled:text-fg-muted disabled:opacity-60";
export const CHIP_KEY_CLASS = "shrink-0 text-fg-secondary group-disabled:text-fg-subtle";

export const CHIP_VALUE_CLASS = "min-w-0 truncate";
/** 弹出层离 chip 的距离（px）。 */
export const CHIP_POPOVER_OFFSET = 6;

/** 截止快捷项：距今天的日历日数（今天 / 明天 / 一周后）。 */
export const DUE_QUICK_DAYS = { today: 0, tomorrow: 1, nextWeek: 7 } as const;
export type DueQuickKey = keyof typeof DUE_QUICK_DAYS;
/** 只选了日期时，截止落在当天这个时刻（本地时间 18:00，下班前）。 */
export const DUE_DEFAULT_HOUR = 18;
/**
 * 截止的完整写法「11月5日 18:00」：一律带时刻，免得被当成当天 24:00；24 小时制。
 * 跨年时再带上年份。字段顺序与月份写法由 locale 决定。
 */
export const DUE_FULL_FORMAT_OPTIONS: Intl.DateTimeFormatOptions = {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
};
export const DUE_FULL_FORMAT_WITH_YEAR_OPTIONS: Intl.DateTimeFormatOptions = {
  ...DUE_FULL_FORMAT_OPTIONS,
  year: "numeric",
};
/** 带偏移 ISO 时间里时区偏移的分钟进制。 */
export const MINUTES_PER_HOUR = 60;
/**
 * UB 返回的截止时间（ISO 8601）：日期、可选时刻、可选偏移（`Z` / `+08:00` / `+0800`）。
 * 分组：1 = 日期，2 = 时刻（含 `T`），3 = 偏移。
 */
export const DUE_WIRE_ISO_PATTERN =
  /^(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?)?(Z|[+-]\d{2}:?\d{2})?$/i;
/** 纯毫秒数的字符串形态（非负整数）。 */
export const DUE_WIRE_MS_PATTERN = /^\d+$/;
/** UB 返回不带偏移时一律按 UTC 解析：补上的时刻与偏移。 */
export const DUE_WIRE_MIDNIGHT = "T00:00:00";
export const DUE_WIRE_UTC_SUFFIX = "Z";
/** `+0800` 规整成 `+08:00`：符号加两位小时之后插冒号。 */
export const DUE_WIRE_ZONE_HOUR_END = 3;
export const DUE_WIRE_ZONE_SEPARATOR = ":";
/** 原生日期输入框的值格式 YYYY-MM-DD 里各段的位数。 */
export const DATE_INPUT_PAD = 2;
export const DATE_INPUT_SEPARATOR = "-";
export const DUE_PANEL_CLASS =
  "w-56 rounded-lg border border-line bg-surface-elevated p-1.5 text-body text-fg shadow-xl";
