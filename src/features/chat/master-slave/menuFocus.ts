/** 菜单类列表的键盘导航：方向键 / Home / End 在菜单项（含开关项）之间移动焦点。 */
const MENU_ITEM_SELECTOR = "[role=menuitem],[role=menuitemcheckbox]";
export const MENU_NAV_KEYS = {
  DOWN: "ArrowDown",
  UP: "ArrowUp",
  HOME: "Home",
  END: "End",
} as const;

/** 按键移动焦点；处理了返回 true（调用方据此 preventDefault）。 */
export function moveMenuFocus(container: HTMLElement | null, key: string): boolean {
  if (!container) return false;
  const items = Array.from(container.querySelectorAll<HTMLButtonElement>(MENU_ITEM_SELECTOR));
  if (items.length === 0) return false;
  const index = items.indexOf(document.activeElement as HTMLButtonElement);
  const next =
    key === MENU_NAV_KEYS.HOME
      ? 0
      : key === MENU_NAV_KEYS.END
        ? items.length - 1
        : key === MENU_NAV_KEYS.DOWN
          ? (index + 1) % items.length
          : key === MENU_NAV_KEYS.UP
            ? (index - 1 + items.length) % items.length
            : -1;
  if (next < 0) return false;
  items[next].focus();
  return true;
}
