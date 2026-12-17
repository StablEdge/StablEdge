/**
 * 插件包裹拖拽（主窗口内、独立窗口两种）的常量。契约见 `.scratch-review/plugin-chat-wrap/拖拽契约.md`。
 */

/**
 * 单次拖拽的最长时长，从带手势的 start 算起；超过即由宿主取消，之后的 end 一律拒绝。
 * start 请求要挂到拖拽结束才回包，所以必须短于宿主 bridge 默认时限（30 秒）。
 * 必须等于独立窗口宿主会话的 `CHIP_DRAG_MAX_DURATION`（`src-tauri/src/plugin/window/chip_drag/mod.rs`）：跨窗口松手落在这里的同一个会话上。
 */
export const PLUGIN_CHIP_DRAG_MAX_MS = 20_000;

/** 拖拽期间每隔多久核对一次来源界面是否还在（卸载即取消）。 */
export const PLUGIN_CHIP_DRAG_LIVENESS_POLL_MS = 250;

/** 预览相对指针的偏移：放在指针右下方，不挡住落点。 */
export const PLUGIN_CHIP_DRAG_PREVIEW_OFFSET_X_PX = 14;
export const PLUGIN_CHIP_DRAG_PREVIEW_OFFSET_Y_PX = 18;
/** 预览盖在所有浮层之上（含弹窗 z-modal 100）。 */
export const PLUGIN_CHIP_DRAG_PREVIEW_Z_INDEX = 10_000;
/** 预览节点标记，测试与截图按它找。 */
export const PLUGIN_CHIP_DRAG_PREVIEW_ATTR = "data-plugin-chip-drag-preview";

export const PLUGIN_CHIP_DRAG_PHASE = {
  START: "start",
  MOVE: "move",
  END: "end",
  CANCEL: "cancel",
} as const;
export type PluginChipDragPhase =
  (typeof PLUGIN_CHIP_DRAG_PHASE)[keyof typeof PLUGIN_CHIP_DRAG_PHASE];

/** 拖拽结束但没有放入的原因，只进日志与 start 的回包，不展示给用户。 */
export const PLUGIN_CHIP_DRAG_CANCEL_REASON = {
  ESCAPE: "escape",
  BLUR: "blur",
  HIDDEN: "hidden",
  TIMEOUT: "timeout",
  UNMOUNTED: "unmounted",
  SUPERSEDED: "superseded",
  RELEASED: "released",
  PLUGIN: "plugin",
  NO_TARGET: "no_target",
} as const;
export type PluginChipDragCancelReason =
  (typeof PLUGIN_CHIP_DRAG_CANCEL_REASON)[keyof typeof PLUGIN_CHIP_DRAG_CANCEL_REASON];

/** 与 `PluginSurfaceHost` 给 iframe 打的实例属性一致：按它找到发起拖拽的那个 iframe。 */
export const PLUGIN_SURFACE_INSTANCE_ATTR = "data-plugin-surface-instance";

export const PLUGIN_CHIP_DRAG_LOG_TAG = "[plugin-chip-drag]";

/** 主键盘取消键。 */
export const PLUGIN_CHIP_DRAG_CANCEL_KEY = "Escape";
