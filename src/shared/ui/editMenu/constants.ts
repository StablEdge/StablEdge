import { getModKeyLabel } from "../../../i18n/modKey";

/** 编辑菜单图标边长（px）。 */
export const EDIT_MENU_ICON_SIZE = 15;

/** 编辑菜单离视口边缘的最小距离（px）。 */
export const EDIT_MENU_BOUNDARY_PADDING = 8;

/** 编辑菜单项的快捷键文案：`Mod+<键>`，macOS 显示 ⌘。 */
export function editShortcut(key: string): string {
  return `${getModKeyLabel()}+${key}`;
}
