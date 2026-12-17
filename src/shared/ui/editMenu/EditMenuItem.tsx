import type React from "react";
import { contextMenuItemClass } from "../overlay";
import { EDIT_MENU_ICON_SIZE } from "./constants";

/**
 * 编辑类右键菜单的一行（图标 + 文案 + 快捷键）。
 * `onMouseDown` 阻止默认，避免点菜单项时目标输入框失焦、选区丢失。
 */
export function EditMenuItem({
  icon: Icon,
  label,
  shortcut,
  disabled,
  onClick,
}: {
  icon: React.ComponentType<{ size?: number }>;
  label: string;
  shortcut: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={`${contextMenuItemClass()} justify-between`}
    >
      <span className="flex items-center gap-2">
        <Icon size={EDIT_MENU_ICON_SIZE} />
        {label}
      </span>
      <span className="ml-6 text-caption text-fg-subtle">{shortcut}</span>
    </button>
  );
}
