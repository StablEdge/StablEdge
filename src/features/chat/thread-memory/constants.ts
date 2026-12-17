/** 「本对话记忆」面板的常量：错误码 → 文案键、加载状态。上限取协议常量（与宿主 / sidecar 同源）。 */
export {
  THREAD_MEMORY_MAX_ENTRIES,
  THREAD_MEMORY_MAX_TOTAL_CHARS,
} from "../../../generated/memoryProtocol";

export const THREAD_MEMORY_STATUS = {
  LOADING: "loading",
  READY: "ready",
  FAILED: "failed",
} as const;
export type ThreadMemoryStatus = (typeof THREAD_MEMORY_STATUS)[keyof typeof THREAD_MEMORY_STATUS];

/** 宿主错误码（`src-tauri/src/commands/thread_memory.rs`、`recall/thread_memory.rs`）。 */
export const THREAD_MEMORY_ERROR = {
  REVISION_CONFLICT: "MEMORY_REVISION_CONFLICT",
  NOT_FOUND: "MEMORY_NOT_FOUND",
  BUDGET_EXCEEDED: "MEMORY_THREAD_BUDGET_EXCEEDED",
  TEXT_INVALID: "MEMORY_THREAD_TEXT_INVALID",
} as const;

export const THREAD_MEMORY_ERROR_KEYS: Readonly<Record<string, string>> = {
  [THREAD_MEMORY_ERROR.REVISION_CONFLICT]: "threadMemory.error.conflict",
  [THREAD_MEMORY_ERROR.NOT_FOUND]: "threadMemory.error.notFound",
  [THREAD_MEMORY_ERROR.BUDGET_EXCEEDED]: "threadMemory.error.budget",
  [THREAD_MEMORY_ERROR.TEXT_INVALID]: "threadMemory.error.empty",
};
export const THREAD_MEMORY_ERROR_GENERIC_KEY = "threadMemory.error.generic";

/**
 * 按钮角上的条数（灰色 UnreadBadge，设计稿 11-12 ⑳）：按钮只有 24 见方，角标外挂在右上角，
 * 不盖住图标；输入框上沿是透明底，不描留缝。
 */
export const THREAD_MEMORY_BADGE_CLASS = "pointer-events-none absolute -right-2 -top-1.5";

/** 行内操作图标尺寸。 */
export const THREAD_MEMORY_ACTION_ICON_SIZE = 13;
/** 编辑框初始行数（编辑态撑满弹层，这只是兜底的最小高度）。 */
export const THREAD_MEMORY_EDIT_ROWS = 4;

/** 列表里每条默认最多显示的行数；下面的类名必须与之对应（Tailwind 只认字面类名）。 */
export const THREAD_MEMORY_PREVIEW_LINES = 2;
export const THREAD_MEMORY_PREVIEW_CLAMP_CLASS = "line-clamp-2";

/** 弹层宽度：接近对话列（max-w-3xl），窗口窄时退到「视口宽 − 边距」。 */
export const THREAD_MEMORY_POPOVER_MAX_WIDTH_PX = 720;
export const THREAD_MEMORY_POPOVER_VIEWPORT_MARGIN_PX = 48;
/** 弹层正文高度上限：取像素上限与视口高度比例的较小者，超出在内部滚动。 */
export const THREAD_MEMORY_POPOVER_MAX_HEIGHT_PX = 640;
export const THREAD_MEMORY_POPOVER_MAX_HEIGHT_VH = 70;
/** 悬停看全文的浮层尺寸，长文本在浮层里滚动。 */
export const THREAD_MEMORY_FULL_TEXT_MAX_WIDTH_PX = 480;
export const THREAD_MEMORY_FULL_TEXT_MAX_HEIGHT_PX = 320;
/** 悬停多久才弹全文，避免鼠标划过列表时连闪。 */
export const THREAD_MEMORY_FULL_TEXT_ENTER_DELAY_S = 0.4;

export const THREAD_MEMORY_POPOVER_WIDTH = `min(${THREAD_MEMORY_POPOVER_MAX_WIDTH_PX}px, calc(100vw - ${THREAD_MEMORY_POPOVER_VIEWPORT_MARGIN_PX}px))`;
export const THREAD_MEMORY_PANEL_MAX_HEIGHT = `min(${THREAD_MEMORY_POPOVER_MAX_HEIGHT_PX}px, ${THREAD_MEMORY_POPOVER_MAX_HEIGHT_VH}vh)`;

export const ESCAPE_KEY = "Escape";
