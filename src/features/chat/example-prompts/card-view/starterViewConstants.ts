/**
 * 示例卡「查看」浮层（0.4.6，契约 .scratch-review/starter-card-view/契约-定稿-11-30.md）的
 * 尺寸、时限、文案键与样式。尺寸上下限与 Rust `starter_types.rs` 同值，改动要两边一起改。
 */
import {
  PLUGIN_WORKSPACE_EVENT,
  PLUGIN_WORKSPACE_METHOD,
} from "../../../../generated/pluginWorkspaceProtocol";

/**
 * 查看浮层（surfaceKind = starter_view）放行的方法与事件，和 Rust `STARTER_VIEW_ALLOWED_METHODS`
 * 一一对应，改动要两边一起改。名单外的一律 `PLUGIN_WORKSPACE_PERMISSION_DENIED`。
 * 主题、语言两个事件由宿主推给页面；`ui.report_crash` 由派发层统一处理。
 */
export const STARTER_VIEW_ALLOWED_METHODS: readonly string[] = [
  PLUGIN_WORKSPACE_METHOD.BRIDGE_READY,
  PLUGIN_WORKSPACE_EVENT.HOST_THEME_CHANGED,
  PLUGIN_WORKSPACE_EVENT.HOST_LOCALE_CHANGED,
  PLUGIN_WORKSPACE_METHOD.WORKER_INVOKE,
  PLUGIN_WORKSPACE_METHOD.WORKER_STATUS,
  PLUGIN_WORKSPACE_METHOD.WORKER_CANCEL,
  PLUGIN_WORKSPACE_METHOD.STORAGE_GET,
  PLUGIN_WORKSPACE_METHOD.UI_REPORT_CRASH,
  PLUGIN_WORKSPACE_METHOD.UI_CLOSE,
  PLUGIN_WORKSPACE_METHOD.STARTER_VIEW_APPLY,
];

/** 浮层宽高上下限（px），与 Rust `STARTER_VIEW_MIN_*` / `STARTER_VIEW_MAX_*` 一致。 */
export const STARTER_VIEW_MIN_WIDTH = 320;
export const STARTER_VIEW_MAX_WIDTH = 640;
export const STARTER_VIEW_MIN_HEIGHT = 240;
export const STARTER_VIEW_MAX_HEIGHT = 720;
/** 清单没写 size 时的尺寸（宿主已代入，这里只作兜底）。 */
export const STARTER_VIEW_DEFAULT_WIDTH = 420;
export const STARTER_VIEW_DEFAULT_HEIGHT = 520;

/** 浮层与主窗口四边至少留这么多（px）。 */
export const STARTER_VIEW_EDGE_GAP_PX = 16;
/** 向上弹时浮层底边与卡片顶边的间距（px）。 */
export const STARTER_VIEW_ANCHOR_GAP_PX = 8;

/** 开始加载（含签发会话）后这么久还没收到 `bridge.ready`，显示加载失败与「重试」。 */
export const STARTER_VIEW_READY_TIMEOUT_MS = 8000;
/**
 * `ui.close` / `starter_view.apply` 先把应答回给页面再关浮层：关浮层会拆掉 iframe，
 * 放到下一个宏任务里，应答（微任务链）已经发出。
 */
export const STARTER_VIEW_CLOSE_AFTER_REPLY_MS = 0;
/** setTimeout 能接受的最大延时；动态卡过期时间更远时不挂定时器。 */
export const STARTER_VIEW_MAX_TIMER_MS = 2_147_483_647;

/** 查看按钮：文案最多占这么宽（px），超出省略、悬停看全文。 */
export const STARTER_VIEW_BUTTON_LABEL_MAX_PX = 88;
export const STARTER_VIEW_BUTTON_ICON_PX = 12;
/** 浮层标题行的插件图标（px）。 */
export const STARTER_VIEW_HEADER_ICON_PX = 16;
export const STARTER_VIEW_STATE_ICON_PX = 20;
export const STARTER_VIEW_CLOSE_ICON_PX = 14;

/** chat 命名空间的文案键；按钮默认文案见 pluginCardConstants 的 PLUGIN_CARD_VIEW_KEY。 */
export const STARTER_VIEW_I18N = {
  LOADING: "empty.plugin.viewLoading",
  LOAD_FAILED: "empty.plugin.viewLoadFailed",
  RETRY: "empty.plugin.viewRetry",
  CRASHED: "empty.plugin.viewCrashed",
  CLOSE: "empty.plugin.viewClose",
} as const;

export const STARTER_VIEW_TEST_ID = {
  POPOVER: "starter-view-popover",
  CLOSE: "starter-view-close",
  RETRY: "starter-view-retry",
  LOADING: "starter-view-loading",
  FAILED: "starter-view-failed",
  CRASHED: "starter-view-crashed",
} as const;

/** 浮层的状态：加载中、页面已就绪、加载失败（超时或 open 报错）、插件崩溃。 */
export const STARTER_VIEW_PHASE = {
  LOADING: "loading",
  READY: "ready",
  FAILED: "failed",
  CRASHED: "crashed",
} as const;

export type StarterViewPhase = (typeof STARTER_VIEW_PHASE)[keyof typeof STARTER_VIEW_PHASE];

/**
 * 卡片底栏里给查看按钮占位的元素：主按钮里放一个看不见的同款占位，名字先截、动作标签不截；
 * 真按钮是主按钮的兄弟元素，量出占位的位置后绝对定位盖上去。
 */
export const STARTER_VIEW_SLOT_ATTR = "data-starter-view-slot";
/** 浮层根节点上的标记：点在它外面算点外面。 */
export const STARTER_VIEW_POPOVER_ATTR = "data-starter-view-popover";

/** 查看按钮：平时无底色，悬停 / 打开时有底色，和「⋯」同一套；打开态另加强调描边。 */
const VIEW_BUTTON_BASE_CLASS =
  "inline-flex h-7 min-w-0 items-center gap-1 rounded-md border border-transparent text-micro text-fg-muted";
export const STARTER_VIEW_BUTTON_CLASS = `${VIEW_BUTTON_BASE_CLASS} absolute -translate-y-1/2 px-1.5 transition-colors hover:bg-surface-hover hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-line-strong aria-expanded:border-brand-border aria-expanded:bg-surface-hover aria-expanded:text-brand`;
export const STARTER_VIEW_BUTTON_ICON_ONLY_CLASS = `${VIEW_BUTTON_BASE_CLASS} absolute w-7 -translate-y-1/2 justify-center transition-colors hover:bg-surface-hover hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-line-strong aria-expanded:border-brand-border aria-expanded:bg-surface-hover aria-expanded:text-brand`;
/** 占位：同样的内边距和内容，高度为 0、不可见，卡片高度不变。 */
export const STARTER_VIEW_SLOT_CLASS = "flex min-w-fit flex-1 justify-end";
export const STARTER_VIEW_SLOT_INNER_CLASS = `${VIEW_BUTTON_BASE_CLASS} invisible h-0 px-1.5`;
/** 窄档：占位跟在文字后面，再让出右侧「⋯」的位置。 */
export const STARTER_VIEW_SLOT_NARROW_CLASS = `${VIEW_BUTTON_BASE_CLASS} invisible h-0 w-7 shrink-0 mr-6`;
export const STARTER_VIEW_BUTTON_LABEL_CLASS = "min-w-0 truncate";
export const STARTER_VIEW_BUTTON_IMG_CLASS = "shrink-0 object-contain";

/** 浮层外框：宿主画，圆角 + 阴影 + 语义底色；内容区不滚动，滚动交给页面。 */
export const STARTER_VIEW_FRAME_CLASS =
  "fixed z-50 flex flex-col overflow-hidden rounded-chat-panel border border-line bg-surface-overlay shadow-chat-pop focus:outline-none";
export const STARTER_VIEW_HEADER_CLASS =
  "flex h-10 shrink-0 items-center gap-2 border-b border-line px-3 text-caption";
export const STARTER_VIEW_HEADER_TITLE_CLASS = "flex min-w-0 flex-1 items-center gap-1.5";
export const STARTER_VIEW_HEADER_NAME_CLASS = "min-w-0 truncate font-semibold text-fg";
export const STARTER_VIEW_HEADER_SEPARATOR_CLASS = "shrink-0 text-fg-subtle";
export const STARTER_VIEW_HEADER_LABEL_CLASS = "min-w-0 flex-1 truncate text-fg-muted";
export const STARTER_VIEW_CLOSE_CLASS =
  "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-line-strong";
export const STARTER_VIEW_BODY_CLASS = "relative min-h-0 flex-1 overflow-hidden";
export const STARTER_VIEW_STATE_CLASS =
  "absolute inset-0 flex flex-col items-center justify-center gap-3 bg-surface-overlay p-6 text-center text-caption text-fg-muted";
export const STARTER_VIEW_RETRY_CLASS =
  "inline-flex h-7 items-center gap-1 rounded-md border border-line px-2.5 text-caption text-fg transition-colors hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-line-strong";
export const STARTER_VIEW_FRAME_IFRAME_CLASS = "h-full w-full border-0 bg-transparent";
/** 页面名与卡片文案之间的分隔符。 */
export const STARTER_VIEW_TITLE_SEPARATOR = "·";
