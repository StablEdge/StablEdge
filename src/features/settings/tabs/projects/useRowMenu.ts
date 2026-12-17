import { useCallback, useState, type MouseEvent } from "react";
import type { PointerAnchor } from "../../../../shared/ui/overlay";
import { MORE_MENU_OFFSET_Y } from "./constants";

interface OpenMenu {
  /** 哪一行的菜单（项目 uuid / 对话 id）。 */
  key: string;
  anchor: PointerAnchor;
}

/** 一张列表同时只开一个行菜单：右键按指针位置开，⋯ 按按钮左下角开。 */
export function useRowMenu() {
  const [menu, setMenu] = useState<OpenMenu | null>(null);

  const openAtPointer = useCallback((event: MouseEvent, key: string) => {
    event.preventDefault();
    setMenu({ key, anchor: { x: event.clientX, y: event.clientY } });
  }, []);

  const openBelow = useCallback((element: HTMLElement, key: string) => {
    const rect = element.getBoundingClientRect();
    setMenu({ key, anchor: { x: rect.left, y: rect.bottom + MORE_MENU_OFFSET_Y } });
  }, []);

  const close = useCallback(() => setMenu(null), []);

  return { menu, openAtPointer, openBelow, close };
}
