/**
 * 待办卡与待办摞（方案 §3.2、§12）：文案键、上限、样式和动画参数。
 * 文案在 chat 命名空间；外部来源名、错误文案沿用 pages 命名空间里待办页的那一份。
 */

export const TODO_KEY = {
  sourceLine: "empty.todo.sourceLine",
  offer: "empty.todo.source.offer",
  offerAnonymous: "empty.todo.source.offerAnonymous",
  agent: "empty.todo.source.agent",
  declined: "empty.todo.source.declined",
  declinedAnonymous: "empty.todo.source.declinedAnonymous",
  badge: "empty.todo.badge",
  expand: "empty.todo.expand",
  collapse: "empty.todo.collapse",
  later: "empty.todo.later",
  accept: "empty.todo.accept",
  accepting: "empty.todo.accepting",
  view: "empty.todo.view",
  retry: "empty.todo.retry",
  dismiss: "empty.todo.dismiss",
  expandedTitle: "empty.todo.expandedTitle",
  seeAll: "empty.todo.seeAll",
  confirmTitle: "empty.todo.confirm.title",
  confirmExternal: "empty.todo.confirm.external",
  confirmOffer: "empty.todo.confirm.offer",
  confirmOk: "empty.todo.confirm.ok",
  confirmCancel: "empty.todo.confirm.cancel",
} as const;

/** 外部来源名：待办页那一份 `issues.intake.source.<来源>`，在 chat 命名空间里带 `pages:` 前缀取。 */
export const TODO_INTAKE_SOURCE_KEY_PREFIX = "pages:issues.intake.source.";

/** 接受了同事的任务、本机待办没建好：渲染时用 pages 命名空间，所以带 `chat:` 前缀。 */
export const TODO_ERROR_NO_ISSUE_KEY = "chat:empty.todo.error.noIssue";

/** 展开区最多列这么多件，多出的放「去待办列表看全部」。 */
export const TODO_EXPANDED_MAX = 8;

/** 待办卡（品牌浅底，不透明的卡面在 exampleCards.css）。高度和普通卡一致，三行：来源、标题、按钮。 */
export const TODO_CARD_CLASS =
  "sd-example-todo flex h-full min-h-28 w-full cursor-pointer flex-col gap-1.5 rounded-2xl px-3.5 py-3 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-focus";
export const TODO_SOURCE_LINE_CLASS =
  "flex min-w-0 items-center gap-1 text-micro font-semibold text-brand";
export const TODO_BADGE_CLASS =
  "ml-auto shrink-0 rounded-full bg-surface-elevated px-2 py-0.5 text-micro font-medium text-brand";
export const TODO_TITLE_CLASS =
  "line-clamp-2 break-words text-body font-medium leading-snug text-fg";
export const TODO_ACTIONS_CLASS = "mt-auto flex items-center gap-1";
export const TODO_TOGGLE_CLASS =
  "mr-auto inline-flex items-center gap-0.5 whitespace-nowrap text-caption text-fg-subtle";
export const TODO_ERROR_CLASS = "line-clamp-2 break-words text-caption text-danger";
export const TODO_SPIN_CLASS = "animate-spin reduce-motion:animate-none";
/** 待办卡位外层：展开时堆叠层上移淡出（exampleCards.css 按 data-expanded 写）。 */
export const TODO_STACK_CLASS = "sd-example-todo-stack relative";
/** 堆叠层换成待办卡的底色（StackedCardShell 的层样式参数）。 */
export const TODO_LAYER_TONE_CLASS = "sd-example-todo-layer";

/** 展开区：对齐 Skill 合集的展开行（整行、浅灰底、圆角 16px）。 */
export const TODO_EXPANDED_ROW_CLASS = "col-span-full space-y-3 rounded-2xl bg-surface-active p-4";
export const TODO_EXPANDED_HEAD_CLASS =
  "flex items-center gap-2 text-body font-medium text-fg-secondary";
export const TODO_EXPANDED_COLLAPSE_CLASS = "ml-auto text-caption text-fg-muted hover:text-fg";
export const TODO_SEE_ALL_CLASS =
  "inline-flex items-center gap-0.5 text-caption text-fg-muted hover:text-fg";

/** 确认框：待办标题和说明。 */
export const TODO_DIALOG_TITLE_CLASS = "line-clamp-2 break-words text-body font-medium text-fg";
export const TODO_DIALOG_HINT_CLASS = "text-body text-fg-secondary";

export const TODO_ICON_SIZE = 13;
export const TODO_TOGGLE_ICON_SIZE = 14;

/** 顶上那件走了，下一件从下面这么远（px）用弹簧升上来。 */
export const TODO_NEXT_RISE_PX = 8;
/** 展开区自上而下揭开 / 自下而上收起（ms）。 */
export const TODO_EXPAND_MS = 360;
export const TODO_COLLAPSE_MS = 200;
/** 揭开时的起始不透明度。 */
export const TODO_EXPAND_FROM_OPACITY = 0.4;
/** 揭开 / 收起用的 clip-path，圆角和展开区一致。 */
export const TODO_CLIP_OPEN = "inset(0 0 0 0 round 16px)";
export const TODO_CLIP_CLOSED = "inset(0 0 100% 0 round 16px)";
