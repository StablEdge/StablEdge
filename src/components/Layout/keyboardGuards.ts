/** 浏览器/ WebView 默认刷新快捷键：桌面壳内禁用，避免误触导致流式状态中断。 */
export const DISABLED_RELOAD_KEY = "F5";

/**
 * 判断是否命中应用内禁用的刷新快捷键。
 *
 * 同时检查 `key` 与 `code`：不同 WebView/键盘布局下二者可能只有一个稳定为 F5。
 */
export function isDisabledReloadShortcut(event: Pick<KeyboardEvent, "key" | "code">): boolean {
  return event.key === DISABLED_RELOAD_KEY || event.code === DISABLED_RELOAD_KEY;
}
