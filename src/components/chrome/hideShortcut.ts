import { formatShortcutCombo, type ShortcutCombo } from "../../i18n/modKey";
import { isMacOS } from "../../platform/os";

/**
 * 隐藏快捷键（Windows：Ctrl+H；macOS：⌃⌘H）的行为：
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

/**
 * 按平台取隐藏快捷键。
 *
 * macOS 专属（合并 domode 时保留，见 macos-merge-protection-checklist「M4」）：
 * Tauri 默认应用菜单（muda）已用 ⌘H「隐藏」、⌥⌘H「隐藏其他」，Ctrl+H 在终端 / 输入框里是退格，
 * 这三个都不能截获；本功能是「最小化 / 只留磨砂背景」，与系统隐藏应用不等价，所以换成没人占用的 ⌃⌘H。
 */
export function hideShortcutCombo(mac: boolean = isMacOS()): ShortcutCombo {
  return mac ? { key: "H", ctrl: true, meta: true } : { key: "H", mod: true };
}

/** 文案里显示的隐藏快捷键（Windows「Ctrl+H」/ macOS「⌃⌘H」）。 */
export function hideShortcutLabel(mac: boolean = isMacOS()): string {
  return formatShortcutCombo(hideShortcutCombo(mac), mac);
}

/**
 * 文案插值 `{{shortcut}}` 的取值。Windows 用 shell 命名空间的 `hideShortcut.keyLabel`
 * （德语为 Strg+H，与改动前文案逐字一致）；macOS 用符号 ⌃⌘H。
 * `translateShell` 传 `useTranslation("shell").t`。
 */
export function hideShortcutText(
  translateShell: (key: "hideShortcut.keyLabel") => string,
  mac: boolean = isMacOS(),
): string {
  return mac ? hideShortcutLabel(true) : translateShell("hideShortcut.keyLabel");
}

/** 「最小化」说明：Windows 收到任务栏，macOS 收到程序坞。 */
export function hideShortcutMinimizeDescKey(
  mac: boolean = isMacOS(),
): "hideShortcut.minimize.desc" | "hideShortcut.minimize.descMac" {
  return mac ? "hideShortcut.minimize.descMac" : "hideShortcut.minimize.desc";
}

export function isHideShortcut(event: KeyboardEvent, mac: boolean = isMacOS()): boolean {
  if (event.shiftKey || event.altKey || event.repeat || event.code !== "KeyH") return false;
  // ⌃⌘ 组合下 `event.key` 可能是控制字符，只按物理键位 `code` 判断。
  if (mac) return event.ctrlKey && event.metaKey;
  return event.ctrlKey || event.metaKey;
}
