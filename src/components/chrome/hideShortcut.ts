/**
 * Ctrl+H（macOS 为 Cmd+H）的行为：
 * - `ask`：尚未选择过——首次按下时弹窗让用户选，选完即记住。
 * - `minimize`：最小化当前窗口。
 * - `clean`：隐去窗口内全部界面，只留透明磨砂背景；再按一次（或 Esc）恢复。
 *   界面只是不可见，对话流、终端等照常运行。
 *
 * 持久化在 UI 偏好，设置页「通用 › 窗口与启动」可改。
 */
export type HideShortcutBehavior = "ask" | "minimize" | "clean";

export const PREF_KEY_HIDE_SHORTCUT_BEHAVIOR = "window.hideShortcutBehavior";

export function resolveHideShortcutBehavior(values: Record<string, string>): HideShortcutBehavior {
  const raw = values[PREF_KEY_HIDE_SHORTCUT_BEHAVIOR];
  return raw === "minimize" || raw === "clean" ? raw : "ask";
}

export function isHideShortcut(event: KeyboardEvent): boolean {
  return (
    (event.ctrlKey || event.metaKey) &&
    !event.shiftKey &&
    !event.altKey &&
    !event.repeat &&
    event.code === "KeyH"
  );
}
