/**
 * 自由浮窗（`FloatingWindowShell`）的常量。
 *
 * 自由浮窗是常驻的应用内 DOM 窗口（如任务画布的 AI 搭建对话），不是锚定在 trigger 上的
 * 弹层：它 portal 到 body、按视口夹紧，不参与轻关闭，也不接管焦点。
 */
import type { FloatingWindowInsets, FloatingWindowSize } from "./floatingWindowGeometry";

/**
 * 主界面档（`OVERLAY_TIER.BASE`）下自由浮窗的 z-index。
 *
 * 浮窗是页面上的常驻窗口，要盖住页面内容，但必须排在这些层下面：
 * - `z-50` 的右键菜单（`CONTEXT_MENU_Z_CLASS`）、拖拽指示线与拖拽幽灵；
 * - 系统提醒（`z-[55]`）、提示气泡（`z-[60]`）、画布拖拽预览（`z-[70]`）、变量引用弹窗（`z-[80]`）；
 * - 弹窗遮罩 `z-modal`（100）与下拉 / 菜单浮层 `POPOVER_Z_INDEX`（110）。
 * 这样从浮窗里打开的下拉、弹窗都能直接盖住浮窗，不需要抬档。
 */
export const FLOATING_WINDOW_Z_INDEX = 45;

/** 调用方未给最小尺寸时的兜底值（px）。 */
export const FLOATING_WINDOW_DEFAULT_MIN_SIZE: Readonly<FloatingWindowSize> = {
  width: 240,
  height: 160,
};

/** 视口四边不留白。 */
export const FLOATING_WINDOW_NO_INSET: Readonly<FloatingWindowInsets> = {
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
};

/** 标在拖拽区（通常是标题栏）上的属性；只有按在这里才会拖动窗口。 */
export const FLOATING_WINDOW_DRAG_HANDLE_ATTR = "data-floating-window-drag-handle";

/** 拖拽区里这些元素上按下不拖窗口（按钮、输入框照常响应）。 */
export const FLOATING_WINDOW_DEFAULT_DRAG_EXCLUDE_SELECTOR =
  "button,a,input,textarea,select,[contenteditable='true'],[role='button']";

/** 只响应主键（左键 / 触控 / 笔）。 */
export const FLOATING_WINDOW_PRIMARY_BUTTON = 0;

/** 右下角改尺寸手柄（无样式热区，叠在内容之上）。 */
export const FLOATING_WINDOW_RESIZE_HANDLE_CLASS =
  "absolute bottom-0 right-0 h-4 w-4 cursor-se-resize touch-none";

/** 测试与调用方定位用的标记。 */
export const FLOATING_WINDOW_ATTR = "data-floating-window";
export const FLOATING_WINDOW_RESIZE_HANDLE_ATTR = "data-floating-window-resize-handle";
export const FLOATING_WINDOW_INTERACTION_ATTR = "data-floating-window-interaction";
export const FLOATING_WINDOW_INTERACTION = {
  IDLE: "idle",
  DRAGGING: "dragging",
  RESIZING: "resizing",
} as const;
