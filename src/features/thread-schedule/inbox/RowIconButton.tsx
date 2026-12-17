/** 行内只放图标的操作按钮：`label` 同时是悬停提示和无障碍名称（用户 11-23：行内操作只留图标）。 */
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { ROW_ICON_BUTTON_CLASS, ROW_ICON_BUTTON_DANGER_CLASS } from "./listLayout";

export type RowIconButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "className" | "aria-label" | "title" | "children"
> & {
  label: string;
  icon: ReactNode;
  /** 删除这类不可恢复的操作：图标用危险色。 */
  danger?: boolean;
};

export function RowIconButton({
  label,
  icon,
  danger = false,
  type = "button",
  ...props
}: RowIconButtonProps) {
  return (
    <button
      type={type}
      title={label}
      aria-label={label}
      {...props}
      className={danger ? ROW_ICON_BUTTON_DANGER_CLASS : ROW_ICON_BUTTON_CLASS}
    >
      {icon}
    </button>
  );
}
