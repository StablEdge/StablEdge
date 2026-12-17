/**
 * 主从对话归属（提问归属方案）前端常量：阈值、尺寸、错误码映射与复用的 class。
 * 视觉 class 从标签栏 / 左栏现有常量派生，一律用语义 token。
 */
import type { StatusTagTone } from "../../../shared/ui/statusDot";
import {
  WORKSPACE_HEADER_ITEM_ACTIVE_CLASS,
  WORKSPACE_HEADER_ITEM_BASE_CLASS,
  WORKSPACE_HEADER_ITEM_GROUPED_IDLE_CLASS,
  WORKSPACE_HEADER_ITEM_IDLE_BG_CLASS,
} from "../../../shared/ui/WorkspaceHeader";
import {
  SIDEBAR_DRAWER_HEADER_CLASS,
  SIDEBAR_DROP_ACTIVE_CLASS,
} from "../../../components/Layout/workspaceSidebar/constants";

/** 宿主侧从对话上限，与 Rust 侧 THREAD_LINK_MAX_SLAVES 一致。 */
export const THREAD_LINK_MAX_SLAVES = 12;

/** 胶囊上最多画几个状态点，超出部分显示 +N。 */
export const CAPSULE_DOT_MAX = 4;

/** 宿主错误码（与 Rust codes.rs 对齐）。 */
export const THREAD_LINK_ERROR = {
  SELF: "THREAD_LINK_SELF",
  NOT_FOUND: "THREAD_LINK_NOT_FOUND",
  DEPTH: "THREAD_LINK_DEPTH",
  LIMIT: "THREAD_LINK_LIMIT",
  STATE_CONFLICT: "THREAD_LINK_STATE_CONFLICT",
  /** 读写 user.db 失败（可重试）。 */
  STORE_FAILED: "THREAD_LINK_STORE_FAILED",
} as const;

/** 错误码 → chat 命名空间文案 key。未知错误落到 GENERIC。 */
export const THREAD_LINK_ERROR_I18N: Readonly<Record<string, string>> = {
  [THREAD_LINK_ERROR.SELF]: "masterSlave.error.self",
  [THREAD_LINK_ERROR.NOT_FOUND]: "masterSlave.error.notFound",
  [THREAD_LINK_ERROR.DEPTH]: "masterSlave.error.depth",
  [THREAD_LINK_ERROR.LIMIT]: "masterSlave.error.limit",
  [THREAD_LINK_ERROR.STATE_CONFLICT]: "masterSlave.error.stateConflict",
  [THREAD_LINK_ERROR.STORE_FAILED]: "masterSlave.error.storeFailed",
};
export const THREAD_LINK_ERROR_I18N_GENERIC = "masterSlave.error.generic";
/** 错误文案的插值参数：上限数字从常量取，文案里不写死。 */
export const THREAD_LINK_ERROR_I18N_PARAMS = { max: THREAD_LINK_MAX_SLAVES } as const;

/** 前端合法性预判给出的原因 key（与上面的宿主错误文案共用）。 */
export const MERGE_REASON = {
  SELF: THREAD_LINK_ERROR_I18N[THREAD_LINK_ERROR.SELF],
  DEPTH: THREAD_LINK_ERROR_I18N[THREAD_LINK_ERROR.DEPTH],
  LIMIT: THREAD_LINK_ERROR_I18N[THREAD_LINK_ERROR.LIMIT],
  ALREADY: "masterSlave.error.already",
} as const;

/** 报告状态（线上值）。 */
export const REPORT_STATE = {
  IDLE: "idle",
  ERROR: "error",
} as const;

/** 胶囊 / 左栏状态点的状态。 */
export const LINK_DOT_TONE = {
  ERROR: "error",
  RUN: "run",
  WAIT: "wait",
  IDLE: "idle",
} as const;
export type LinkDotTone = (typeof LINK_DOT_TONE)[keyof typeof LINK_DOT_TONE];

/** 状态点排序优先级：报错最前，其次等用户、运行中、空闲。 */
export const LINK_DOT_PRIORITY: Readonly<Record<LinkDotTone, number>> = {
  error: 0,
  wait: 1,
  run: 2,
  idle: 3,
};

/** 状态点按 StatusTag 的五档上色（样式见 shared/ui/statusDot）。 */
export const LINK_DOT_STATUS_TONE: Readonly<Record<LinkDotTone, StatusTagTone>> = {
  error: "bad",
  run: "run",
  wait: "wait",
  idle: "off",
};

/** 状态文字 key：状态点提示、待确定状态块、标签栏下拉共用。 */
export const LINK_DOT_TONE_LABEL_KEY: Readonly<Record<LinkDotTone, string>> = {
  error: "masterSlave.status.error",
  run: "masterSlave.status.run",
  wait: "masterSlave.status.wait",
  idle: "masterSlave.status.idle",
};

/** 标签组外框右侧内边距（设计稿 .cap padding-right 2px）。 */
export const CAPSULE_FRAME_PAD_RIGHT_CLASS = "pr-0.5";
/**
 * 标签组外框（设计稿 .cap，用户 11-03）：整组只有这一层底色和圆角，与普通标签同底色、同高。
 * 里面主标签、组内标签和 ▾ 紧挨着排，各自不再画底色。
 */
export const CAPSULE_FRAME_CLASS = `flex h-8 shrink-0 items-center rounded-lg ${WORKSPACE_HEADER_ITEM_IDLE_BG_CLASS} ${CAPSULE_FRAME_PAD_RIGHT_CLASS}`;
/**
 * 组末尾的 ▾：框内的小图标按钮，平时透明，悬停或展开时才显示 surface-hover 底；
 * 高度比外框（h-8）小一圈。
 */
export const SLAVE_MENU_TRIGGER_CLASS =
  "flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-surface-hover hover:text-fg aria-expanded:bg-surface-hover aria-expanded:text-fg";
export const SLAVE_MENU_IDLE_CLASS = "text-fg-muted";
/** 下拉里当前正在看的那一行，以及激活从对话时 ▾ 的字色。 */
export const SLAVE_MENU_ACTIVE_CLASS = WORKSPACE_HEADER_ITEM_ACTIVE_CLASS;
export const SLAVE_MENU_TRIGGER_ACTIVE_CLASS = "text-fg";
export const SLAVE_MENU_LIST_CLASS = "max-w-sm";
/** 下拉最小宽度（设计稿 264px，用 rem 跟随全局字号）；实际宽度还不小于整个标签组。 */
export const SLAVE_MENU_MIN_WIDTH = "16.5rem";
/** 下拉的 min-width：取最小宽度与标签组宽度中较大的一个。 */
export function slaveMenuMinWidth(groupWidthPx: number): string {
  return groupWidthPx > 0
    ? `max(${SLAVE_MENU_MIN_WIDTH}, ${groupWidthPx}px)`
    : SLAVE_MENU_MIN_WIDTH;
}
/** 协作对话行高与操作行高（设计稿 .row 32px / .act 30px，取最近的档位）。 */
export const SLAVE_MENU_ROW_HEIGHT_CLASS = "h-8";
export const SLAVE_MENU_ACTION_HEIGHT_CLASS = "h-7";
/** 协作对话行：整行可拖（悬停 grab），没有拖动手柄。 */
export const SLAVE_MENU_ROW_CLASS = `flex w-full ${SLAVE_MENU_ROW_HEIGHT_CLASS} cursor-grab select-none items-center gap-2 rounded-chat-control px-2 text-left text-body transition-colors active:cursor-grabbing`;
export const SLAVE_MENU_ROW_IDLE_CLASS = "text-fg hover:bg-surface-hover";
/** 没在本栏打开的协作对话：标题用 muted。 */
export const SLAVE_MENU_ROW_CLOSED_TITLE_CLASS = "text-fg-muted";
const SLAVE_MENU_ACTION_BASE_CLASS = `flex w-full ${SLAVE_MENU_ACTION_HEIGHT_CLASS} items-center gap-2 rounded-chat-control px-2 text-left text-body transition-colors`;
export const SLAVE_MENU_ACTION_CLASS = `${SLAVE_MENU_ACTION_BASE_CLASS} text-fg-secondary hover:bg-surface-hover hover:text-fg`;
export const SLAVE_MENU_ACTION_DANGER_CLASS = `${SLAVE_MENU_ACTION_BASE_CLASS} text-danger hover:bg-danger-soft`;
/** 「固定展开」开着时右侧的 ✓。 */
export const SLAVE_MENU_CHECK_CLASS = "ml-auto shrink-0 text-chat-selected-fg";
/** 顶部小标题「协作对话 N」与底部拖动提示：micro 浅字。 */
export const SLAVE_MENU_HEADER_CLASS =
  "flex items-center justify-between px-2 pb-0.5 pt-1 text-micro text-fg-subtle";
export const SLAVE_MENU_FOOTER_CLASS = "px-2 pb-0.5 pt-1 text-micro text-fg-subtle";
/** 状态小标签（chip）：语义色底 + 同档文字色。 */
export const SLAVE_MENU_CHIP_CLASS =
  "inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded-chat-tag px-1.5 text-micro leading-none";
export const SLAVE_MENU_CHIP_SOFT_CLASS: Readonly<Record<StatusTagTone, string>> = {
  run: "bg-chat-status-run-soft",
  wait: "bg-chat-status-wait-soft",
  ok: "bg-chat-status-ok-soft",
  bad: "bg-chat-status-bad-soft",
  off: "bg-chat-status-off-soft",
};
/**
 * 固定展开时从下拉拖出一行：下拉不关，拖动中半透明且不接指针（不挡落点），松手后恢复。
 * 淡入淡出时长与下面的毫秒常量一致。
 */
export const SLAVE_MENU_DRAG_FADE_MS = 150;
export const SLAVE_MENU_FADE_CLASS = "transition-opacity";
export const SLAVE_MENU_DRAGGING_CLASS = "pointer-events-none opacity-40";
/**
 * 下拉以整个标签组为基准、左边缘对齐组左边缘（设计稿 .menu{left:0} 相对 .cap），
 * 与组底边的间距同设计稿（菜单 top 36 - 组高 30）。放不下时由共享定位的 flip / shift 翻转平移。
 */
export const SLAVE_MENU_PLACEMENT = "bottom-start";
export const SLAVE_MENU_OFFSET_PX = 6;
export const SLAVE_MENU_ICON_SIZE = 12;
/** 固定展开时未打开的协作对话占位：组内标签外观（不自带底色）叠加斜体与半透明。 */
export const GHOST_SLAVE_TAB_CLASS = `${WORKSPACE_HEADER_ITEM_BASE_CLASS} ${WORKSPACE_HEADER_ITEM_GROUPED_IDLE_CLASS} italic opacity-60`;

/** 标签栏合并提示条。 */
export const MERGE_HINT_CLASS =
  "pointer-events-none fixed z-50 rounded-md border px-2 py-1 text-caption shadow-sm";
export const MERGE_HINT_OK_CLASS = "border-brand-border bg-surface-overlay text-fg";
export const MERGE_HINT_BAD_CLASS = "border-danger-border bg-danger-soft text-danger";
/** 提示条相对指针的偏移。 */
export const MERGE_HINT_OFFSET_PX = 14;

/** 左栏项目小标签（ToneTag neutral）的宽度上限。 */
export const SIDEBAR_LINK_PROJECT_TAG_CLASS = "ml-1 max-w-20";
/**
 * 从对话缩进一级，与 fork 子行同一套网格（workspaceSidebar/sidebarRowDepth.ts）：竖线用语义 hairline，
 * 位置按主对话 depth 另取 SIDEBAR_NESTED_RAIL_CLASS（落在主对话图标中线）；从对话行自己用 `nested` 的
 * 左内边距，图标格起点因此等于主对话标题起点。
 */
export const SIDEBAR_SLAVE_INDENT_CLASS = "border-l border-line-hairline";
/**
 * 主对话行的网络图标按钮：叠在对话行图标格上（行内对齐，不占行外空间），
 * 24px 热区以图标格中线为中心（left 按 depth 另取 SIDEBAR_ICON_CENTER_LEFT_CLASS）。
 * z-10：对话行内任何定位元素（运行指示等）都不能盖住它，否则点了展不开。
 */
export const SIDEBAR_LINK_TOGGLE_CLASS =
  "absolute top-1/2 z-10 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded hover:bg-surface-hover";
/** 主对话的网络图标始终用主题色，和普通对话区分（用户 11-02 19:45）；收起时略淡。 */
export const SIDEBAR_LINK_TOGGLE_OPEN_CLASS = "text-brand";
export const SIDEBAR_LINK_TOGGLE_CLOSED_CLASS = "text-brand opacity-70 hover:opacity-100";
/** 主对话行尾的从对话数。 */
export const SIDEBAR_SLAVE_COUNT_CLASS = "shrink-0 text-micro tabular-nums";
/** 行尾「从对话数 + chevron」展开钮：与网络图标同一个开关，热区只包住数字与箭头。 */
export const SIDEBAR_SLAVE_COUNT_TOGGLE_CLASS =
  "flex shrink-0 items-center gap-0.5 rounded px-1 text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg";
/** 展开钮里的 chevron：展开时转向下，「减少动态效果」时不播旋转动画。 */
export const SIDEBAR_SLAVE_CHEVRON_CLASS =
  "shrink-0 transition-transform reduce-motion:transition-none";
export const SIDEBAR_SLAVE_CHEVRON_OPEN_CLASS = "rotate-90";
export const SIDEBAR_SLAVE_CHEVRON_SIZE = 11;
/** P3 待答数的预留位（P1 不显示内容，只占位保证对齐）。 */
export const SIDEBAR_PENDING_SLOT_CLASS = "w-0 shrink-0";
/** 写命令失败提示：固定在窗口底部居中，停留时长。 */
export const THREAD_LINK_NOTICE_CLASS =
  "fixed bottom-6 left-1/2 z-50 max-w-sm -translate-x-1/2 shadow-sm";
export const THREAD_LINK_NOTICE_MS = 4000;
/** 左栏跨项目「主从组」行：项目抽屉标题行外观 + 品牌浅底；拖对话经过可设为协作对话时高亮。 */
export const SIDEBAR_LINK_GROUP_ROW_CLASS = `${SIDEBAR_DRAWER_HEADER_CLASS} w-full bg-brand-soft text-fg ${SIDEBAR_DROP_ACTIVE_CLASS}`;
