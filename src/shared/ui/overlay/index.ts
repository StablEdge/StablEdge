export {
  acquireOverlayBrowserAvoidance,
  overlayPanelBounds,
  overlayPanelProps,
  useOverlayBrowserAvoidance,
  type OverlayBrowserAvoidanceOptions,
  type OverlayWithin,
} from "./browserAvoidance";
export { CascaderShell, type CascaderShellProps } from "./CascaderShell";
export {
  CONTEXT_MENU_COMPACT_WIDTH_CLASS,
  CONTEXT_MENU_DIVIDER_CLASS,
  CONTEXT_MENU_MIN_WIDTH_CLASS,
  CONTEXT_MENU_OVERLAY_Z_CLASS,
  CONTEXT_MENU_PANEL_CLASS,
  CONTEXT_MENU_TAB_WIDTH_CLASS,
  CONTEXT_MENU_WIDE_WIDTH_CLASS,
  CONTEXT_MENU_Z_CLASS,
  ContextMenuShell,
  contextMenuItemClass,
  type ContextMenuShellProps,
} from "./ContextMenuShell";
export { DropdownShell, type DropdownShellProps } from "./DropdownShell";
export {
  FLOATING_WINDOW_ATTR,
  FLOATING_WINDOW_DEFAULT_DRAG_EXCLUDE_SELECTOR,
  FLOATING_WINDOW_DRAG_HANDLE_ATTR,
  FLOATING_WINDOW_INTERACTION,
  FLOATING_WINDOW_INTERACTION_ATTR,
  FLOATING_WINDOW_RESIZE_HANDLE_ATTR,
  FLOATING_WINDOW_Z_INDEX,
} from "./constants";
export {
  clampFloatingWindowRect,
  readFloatingWindowViewport,
  type FloatingWindowBounds,
  type FloatingWindowInsets,
  type FloatingWindowPoint,
  type FloatingWindowRect,
  type FloatingWindowSize,
} from "./floatingWindowGeometry";
export { FloatingWindowShell, type FloatingWindowShellProps } from "./FloatingWindowShell";
export { OverlayPortal, type OverlayPortalProps } from "./OverlayPortal";
// PopoverShell 不从这里导出：它依赖 antd，从 "antd" 根入口加载会连带 Modal 等模块（Modal 一加载就在
// document 上挂 click 监听、每次点击留一个定时器）。用的地方直接引 overlay/PopoverShell（R7 静态检查）。
export {
  createPointerAnchor,
  useOverlayPosition,
  type OverlayVirtualAnchor,
  type PointerAnchor,
  type UseOverlayPositionOptions,
} from "./useOverlayPosition";
