/**
 * 「对话定时」页的表格布局（设计稿 v3，用户 11-23 批）：两个子页、列宽、组、行内图标操作。
 * 行、表头、组头、外壳、字样全部用 `shared/ui/dataList`（同待办页），这里只放本页的列与浮层参数。
 */
import type { DataListCellLayout } from "../../../shared/ui/dataList";
import { SCHEDULE_STATUS } from "./constants";

/** 子页：定时列表 ｜ 运行记录。 */
export const SCHEDULE_VIEW = {
  SCHEDULES: "schedules",
  RUNS: "runs",
} as const;
export type ScheduleView = (typeof SCHEDULE_VIEW)[keyof typeof SCHEDULE_VIEW];

/** 运行记录的快筛：全部 / 未读。 */
export const RUN_VIEW = {
  ALL: "all",
  UNREAD: "unread",
} as const;
export type RunView = (typeof RUN_VIEW)[keyof typeof RUN_VIEW];

/** 定时列表按状态分组的顺序；已取消的默认收起。 */
export const SCHEDULE_GROUPS: readonly string[] = [
  SCHEDULE_STATUS.ACTIVE,
  SCHEDULE_STATUS.PAUSED,
  SCHEDULE_STATUS.CANCELLED,
];
export const SCHEDULE_GROUPS_COLLAPSED: readonly string[] = [SCHEDULE_STATUS.CANCELLED];
/** 组头带一句说明的组。 */
export const SCHEDULE_GROUPS_WITH_HINT: readonly string[] = [SCHEDULE_STATUS.CANCELLED];

/** 运行记录按到点那天分组：今天 / 更早。 */
export const RUN_GROUP = {
  TODAY: "today",
  EARLIER: "earlier",
} as const;
export type RunGroup = (typeof RUN_GROUP)[keyof typeof RUN_GROUP];

/** 定时列表的列：状态图标 | 标题 + 规则 | 去处 | 下次运行 | 已运行 | 来源对话。 */
export const SCHEDULE_COLUMN = {
  status: { width: "w-3.5", className: "flex items-center justify-center" },
  title: { grow: true },
  target: { width: "w-24" },
  next: { width: "w-36", align: "end" },
  runs: { width: "w-14", align: "end" },
  source: { width: "w-36" },
} as const satisfies Record<string, DataListCellLayout>;

/** 运行记录的列：未读点 | 定时 + 结果 | 状态 | 计划时间。 */
export const RUN_COLUMN = {
  unread: { width: "w-2", className: "flex items-center" },
  title: { grow: true },
  status: { width: "w-28" },
  due: { width: "w-36", align: "end" },
} as const satisfies Record<string, DataListCellLayout>;

/**
 * 定时行的操作浮层：贴在行右端，最多盖住来源对话 / 已运行两列（同待办页）；左边缘用渐变过渡，
 * 被盖住的字是淡出去的，不会硬切出半个字（用户 11-23）。
 */
export const SCHEDULE_ACTIONS_OVERLAY_CLASS =
  "right-0 max-w-md pl-3 pr-1 before:pointer-events-none before:absolute before:inset-y-0 before:right-full before:w-8 before:bg-gradient-to-r before:from-transparent before:to-surface-hover before:content-['']";
/** 浮层里那一排按钮（`pr-3` 加浮层 `pr-1` 与行的 `px-4` 对齐）。 */
export const ROW_ACTIONS_CLASS = "flex shrink-0 items-center gap-1 pr-3";

/**
 * 运行记录行：操作不浮在上面，而是悬停 / 行内聚焦时换掉「计划时间」那一格，状态标签一直完整可见
 *（用户 11-23：不能把「需要你处理」截成半截）。操作那一格至少和计划时间一样宽，列不跳；
 * 放不下时从标题列里让出宽度，标题后的说明按省略号截断。
 */
export const RUN_ROW_HOST_CLASS = "group focus-within:bg-surface-hover";
export const RUN_ROW_MAIN_CLASS = "focus:outline-none";
export const RUN_DUE_IDLE_CLASS = "group-hover:hidden group-focus-within:hidden";
export const RUN_ACTIONS_CLASS =
  "hidden min-w-36 shrink-0 items-center justify-end gap-1 group-hover:flex group-focus-within:flex";

/**
 * 运行记录标题后那句结果说明：排版同 `DATA_LIST_CELL_HINT_CLASS` 但不带字色（两个字色类同时出现时
 * 谁生效看 CSS 顺序），字色按内容取：被拦下的步骤 / 错误码 / 摘要。
 */
export const RUN_HINT_CLASS = "min-w-0 flex-1 basis-0 truncate text-caption";
export const RUN_HINT_SUMMARY_CLASS = "text-fg-muted";
export const RUN_HINT_ATTENTION_CLASS = "text-warning";
export const RUN_HINT_ERROR_CLASS = "text-danger";

/** 行内只放图标的按钮（悬停出 tooltip，读屏读 aria-label）。 */
const ROW_ICON_BUTTON_BASE_CLASS =
  "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-focus";
export const ROW_ICON_BUTTON_CLASS = `${ROW_ICON_BUTTON_BASE_CLASS} text-fg-muted hover:bg-surface-active hover:text-fg`;
/** 删除：字色不叠在普通档上（两个字色类同时出现时谁生效看 CSS 顺序）。 */
export const ROW_ICON_BUTTON_DANGER_CLASS = `${ROW_ICON_BUTTON_BASE_CLASS} text-danger hover:bg-danger-soft`;
export const ROW_ICON_SIZE = 15;

/** 页面外壳：整体限宽居中（`PAGE_CONTENT_WIDTH_CLASS`，同待办页），工具条、表头、各组竖排。 */
export const PAGE_STACK_CLASS = "flex flex-col gap-4";
/** 工具条：子页切换在左，搜索 / 筛选 / 快筛随后，计数或「全部已读」靠右。 */
export const TOOLBAR_CLASS = "flex min-h-8 flex-wrap items-center gap-3";
export const TOOLBAR_RIGHT_CLASS = "ml-auto";
/** 子页标签里文字与未读数横排。 */
export const VIEW_TAB_LABEL_CLASS = "inline-flex items-center gap-1.5";

/** 组头的展开 / 收起箭头、状态图标尺寸。 */
export const GROUP_CHEVRON_SIZE = 14;
export const STATUS_GLYPH_SIZE = 12;

/** 顶栏搜索最多收的字数。 */
export const SCHEDULE_QUERY_MAX_CHARS = 200;
