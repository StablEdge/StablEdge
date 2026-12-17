import { useState } from "react";

export type MenuAnchor = { x: number; y: number };

/**
 * 侧栏行的右键菜单状态。键盘（菜单键 / Shift+F10）触发的 contextmenu 没有指针坐标，
 * 退回到行元素左下角弹出。
 */
export function useSidebarContextMenu() {
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const openFromEvent = (e: React.MouseEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.clientX === 0 && e.clientY === 0) {
      const rect = e.currentTarget.getBoundingClientRect();
      setAnchor({ x: rect.left + 8, y: rect.bottom });
    } else {
      setAnchor({ x: e.clientX, y: e.clientY });
    }
  };
  return { anchor, openFromEvent, close: () => setAnchor(null) };
}
