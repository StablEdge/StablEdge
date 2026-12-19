import { formatShortcutCombo } from "../../../i18n/modKey";
import { isMacOS } from "../../../platform/os";

/** 编辑菜单图标边长（px）。 */
export const EDIT_MENU_ICON_SIZE = 15;

/** 编辑菜单离视口边缘的最小距离（px）。 */
export const EDIT_MENU_BOUNDARY_PADDING = 8;

/**
 * 编辑菜单项的快捷键文案：Windows `Ctrl+<键>`；macOS 按系统惯例 `⌘<键>`（不带加号）。
 * 保护清单 §29。
 */
export function editShortcut(key: string): string {
  return formatShortcutCombo({ key, mod: true });
}

/** 重做：Windows `Ctrl+Y`；macOS 按系统惯例 `⇧⌘Z`。 */
export function redoShortcut(): string {
  return isMacOS() ? formatShortcutCombo({ key: "Z", mod: true, shift: true }) : editShortcut("Y");
}
