// 插件独立窗口 API 的数据类型。从 workspace.ts 按职责拆出，workspace.ts 原名重导出，引用方不用改。

/** @since 0.4.5 manifest `contributions.windows[].chrome`。 */
export type PluginWindowChrome = "app" | "none" | "system";

/** @since 0.4.5 宿主签发的不透明窗口句柄；只在当前会话内有效，不要持久化。 */
export type PluginWindowHandle = string;

/** @since 0.4.5 `single_instance` 窗口已打开时只聚焦并返回旧句柄。 */
export interface PluginWindowOpenResult {
  window_handle: PluginWindowHandle;
}

/** @since 0.4.5 逻辑像素。 */
export interface PluginWindowSize {
  width: number;
  height: number;
}

/** @since 0.4.5 `window.closed` 的关闭原因。 */
export type PluginWindowCloseReason =
  | "user"
  | "plugin"
  | "disabled"
  | "logout"
  | "host_exit"
  | "crashed";

/**
 * @since 0.4.5 当前窗口实际生效的能力。宿主按已授予权限与平台能力裁剪，
 * 插件应据此降级，而不是假设 manifest 声明一定生效。
 */
export interface PluginWindowCapabilities {
  platform: string;
  chrome: PluginWindowChrome;
  transparent: boolean;
  always_on_top: boolean;
  taskbar: boolean;
  rounded_corners: boolean;
  layouts: string[];
  /** 是否已获 `ui.window.position`（可调 `setPosition` / `displays`）。 */
  position: boolean;
}

/**
 * @since 0.4.5 `window.setPosition` 的目标位置。坐标是相对该显示器**工作区左上角**的逻辑像素整数
 * （-3840–7680）；`display` 是 `displays()` 返回的 `index`（0–15）。
 */
export interface PluginWindowPosition {
  x: number;
  y: number;
  display: number;
}

/** @since 0.4.5 `window.displays` 的一项：只有序号与工作区逻辑尺寸，不含屏幕坐标和鼠标位置。 */
export interface PluginWindowDisplay {
  index: number;
  width: number;
  height: number;
  primary: boolean;
}

/** @since 0.4.5 `window.opened` 事件载荷。 */
export interface PluginWindowOpenedEvent {
  window_id: string;
  window_handle: PluginWindowHandle;
}

/** @since 0.4.5 `window.closed` 事件载荷。 */
export interface PluginWindowClosedEvent extends PluginWindowOpenedEvent {
  reason: PluginWindowCloseReason;
}

/** @since 0.4.5 `window.focus_changed` 事件载荷（宿主去抖）。 */
export interface PluginWindowFocusEvent {
  window_handle: PluginWindowHandle;
  focused: boolean;
}

/** @since 0.4.5 */
export interface PluginWindowEventMap {
  opened: PluginWindowOpenedEvent;
  closed: PluginWindowClosedEvent;
  focus_changed: PluginWindowFocusEvent;
}
