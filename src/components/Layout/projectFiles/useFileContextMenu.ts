import { useCallback, useRef, useState } from "react";

/** 右键菜单作用目标：文件 / 文件夹 / 空白区（path 为根目录）。 */
export type MenuTargetKind = "file" | "dir" | "empty";

export interface MenuTarget {
  kind: MenuTargetKind;
  /** 文件/文件夹的绝对路径；空白区为根目录路径。 */
  path: string;
}

export interface FileMenuState {
  x: number;
  y: number;
  target: MenuTarget;
}

/** 文件树右键菜单状态；关闭交互与边界定位由 ContextMenuShell 统一处理。 */
export function useFileContextMenu() {
  const [menu, setMenu] = useState<FileMenuState | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const openMenu = useCallback((e: React.MouseEvent, target: MenuTarget) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, target });
  }, []);

  const closeMenu = useCallback(() => setMenu(null), []);

  return { menu, menuRef, openMenu, closeMenu };
}
