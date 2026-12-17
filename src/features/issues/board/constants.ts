/**
 * 待办看板（uiux-1105 设计稿）的常量：五列、「要我处理」里的小节顺序、已完成默认显示几条，
 * 以及看板用到的样式类。层次只靠底色（列 = 雾块，卡片 = 嵌套层），不描边。
 */
import { Kanban, List, type LucideIcon } from "../../../shared/ui/icons";
import type { StatusTagTone } from "../../../shared/ui/StatusTag";
import type { IssueListGroupKey } from "../list/constants";
import type { IssuesLayout } from "./layoutStore";

/** 两种显示方式的图标（页头切换与选择卡片共用）。 */
export const LAYOUT_ICON: Readonly<Record<IssuesLayout, LucideIcon>> = {
  list: List,
  board: Kanban,
};

/** 看板的五列，从左到右即「事情往前走」的方向。 */
export const BOARD_COLUMNS = ["intake", "todo", "doing", "needs", "done"] as const;
export type BoardColumnKey = (typeof BOARD_COLUMNS)[number];

/**
 * 「要我处理」列里按这个顺序分小节（各带计数）；与列表「要我处理」的各组（除待接受）同名。
 * 被拒绝退回的任务不在这一列：和列表一样并进「待接受」列（用户 11-19 定）。
 */
export const NEEDS_SECTIONS: readonly IssueListGroupKey[] = [
  "answer",
  "approve",
  "failed",
  "check",
  "review",
];

/** 列表的组 → 看板的列。 */
export const GROUP_COLUMN: Readonly<Record<IssueListGroupKey, BoardColumnKey>> = {
  intake: "intake",
  answer: "needs",
  approve: "needs",
  failed: "needs",
  check: "needs",
  review: "needs",
  doing: "doing",
  todo: "todo",
  done: "done",
};

/** 列头小圆点的颜色档（同对话状态五档）。 */
export const COLUMN_TONE: Readonly<Record<BoardColumnKey, StatusTagTone>> = {
  intake: "off",
  todo: "off",
  doing: "run",
  needs: "wait",
  done: "ok",
};

/** 「已完成」列默认只显示最近几条，其余点「再显示 N 条」。 */
export const DONE_PREVIEW = 5;

/** 拖动超过这个距离（px）才算开始拖，否则当作点击。 */
export const DRAG_START_DISTANCE = 5;

/** 快速新建的标题上限（同设计稿）。 */
export const QUICK_ADD_MAX_CHARS = 80;

/** i18n key 前缀（namespace 同任务页 `pages`）。 */
export const BOARD_I18N_PREFIX = "issues.board";

/** 派单框没选负责人就收起时，看板顶部提示的 key（`issues.board.*`）。 */
export const BOARD_ASSIGN_CANCELLED_NOTICE = "notice.startCancelled";

/** DOM 上标记列 / 卡片的属性：拖动时按指针位置找落点列，关弹窗后把焦点放回卡片。 */
export const BOARD_COLUMN_ATTR = "data-board-col";
export const BOARD_CARD_ATTR = "data-issue-id";

export const BOARD_SCROLL_CLASS = "flex min-h-0 flex-1 gap-2 overflow-x-auto px-4 pb-4 pt-3";
/** 栏目不设上限，宽窗口下平分撑满全宽（用户 11-25）。 */
export const BOARD_COLUMN_CLASS =
  "relative flex min-h-0 min-w-48 flex-1 basis-52 flex-col rounded-chat-block bg-chat-block transition-[background-color,opacity] duration-150";
/**
 * 看板放得下所有栏目所需的最小宽度（与上面两行的 min-w-48 / gap-2 / px-4 对应）。
 * 页面比这窄时自动改用列表，不再横向挤或换行（用户 11-25）；记住的显示方式不变。
 */
export const BOARD_COLUMN_MIN_PX = 192;
export const BOARD_GAP_PX = 8;
export const BOARD_PADDING_X_PX = 32;
/** 收窄后的「已完成」：一条竖栏，点一下展开。 */
export const BOARD_COLUMN_NARROW_CLASS =
  "relative flex w-11 shrink-0 cursor-pointer flex-col items-center gap-2 rounded-chat-block bg-chat-block py-3 text-caption font-semibold text-fg-subtle transition-colors hover:bg-chat-hover [writing-mode:vertical-rl]";
/** 拖动时：能放的列底色混一点主色（悬停其上再深一点），放不下的列变淡。 */
export const BOARD_DROP_OK_CLASS = "bg-brand-soft";
export const BOARD_DROP_NO_CLASS = "opacity-50";
export const BOARD_DROP_OVER_CLASS = "bg-chat-selected";
export const BOARD_DROP_LABEL_BASE_CLASS =
  "pointer-events-none absolute inset-x-2 bottom-2.5 z-10 rounded-chat-panel px-2.5 py-2 text-center text-caption font-medium shadow-chat-pop";
export const BOARD_DROP_LABEL_OK_CLASS = "bg-brand text-on-accent";
export const BOARD_DROP_LABEL_NO_CLASS = "bg-fg text-surface";

export const BOARD_COLUMN_HEAD_CLASS =
  "flex items-center gap-2 py-2.5 pl-3.5 pr-2.5 text-caption font-semibold text-fg-subtle";
export const BOARD_COLUMN_COUNT_CLASS = "font-mono text-micro font-medium tabular-nums";
/** 「要我处理」有事时计数用主色浅底，一眼看到。 */
export const BOARD_COLUMN_COUNT_NEEDS_CLASS =
  "inline-grid h-5 min-w-5 place-items-center rounded-chat-tag bg-brand-soft px-1 font-mono text-micro font-medium tabular-nums text-brand";
export const BOARD_CARDS_CLASS =
  "flex min-h-10 flex-1 flex-col gap-1.5 overflow-y-auto px-1.5 pb-2";
export const BOARD_SECTION_CLASS =
  "flex items-center gap-1.5 px-2 pt-2 text-micro font-medium text-fg-subtle first:pt-0";
export const BOARD_EMPTY_CLASS = "px-2.5 py-5 text-center text-caption text-fg-subtle";
export const BOARD_ICON_BUTTON_CLASS =
  "ml-auto inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-chat-control text-fg-muted transition-colors hover:bg-chat-hover hover:text-fg focus-visible:bg-chat-hover focus-visible:outline-none";
export const BOARD_TEXT_BUTTON_CLASS =
  "h-7 shrink-0 rounded-chat-control text-caption text-fg-muted transition-colors hover:bg-chat-hover hover:text-fg-secondary";

export const BOARD_CARD_CLASS =
  "relative cursor-grab select-none rounded-chat-block bg-chat-inset px-3 py-2.5 text-left transition-[background-color,box-shadow,opacity] duration-150 hover:bg-chat-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus";
/** 不能拖的卡片（要我处理、待接入）：没有抓手光标。 */
export const BOARD_CARD_STATIC_CLASS = "cursor-pointer";
export const BOARD_CARD_ACTIVE_CLASS = "bg-brand-soft hover:bg-brand-soft";
export const BOARD_CARD_DRAGGING_CLASS = "opacity-40";
export const BOARD_CARD_GHOST_CLASS =
  "pointer-events-none fixed z-50 rotate-2 cursor-grabbing rounded-chat-block bg-chat-hover px-3 py-2.5 shadow-chat-pop";
export const BOARD_CARD_TITLE_CLASS = "line-clamp-2 break-words text-body font-medium text-fg";
export const BOARD_CARD_TITLE_DONE_CLASS = "text-fg-subtle line-through";
export const BOARD_CARD_ROW_CLASS =
  "mt-2 flex min-w-0 items-center gap-2 text-caption text-fg-muted";
export const BOARD_CARD_QUOTE_CLASS =
  "mt-2 line-clamp-2 rounded-chat-control bg-chat-block px-2 py-1.5 text-caption text-fg-secondary";
export const BOARD_CARD_ACTIONS_CLASS = "mt-2.5 flex gap-1.5";
export const BOARD_PROGRESS_TRACK_CLASS = "mt-2.5 h-0.5 overflow-hidden rounded-sm bg-chat-hover";
export const BOARD_PROGRESS_FILL_CLASS =
  "h-full rounded-sm bg-brand transition-[width] duration-500";
export const BOARD_CARD_STEP_CLASS = "mt-1.5 truncate text-caption text-fg-muted";
