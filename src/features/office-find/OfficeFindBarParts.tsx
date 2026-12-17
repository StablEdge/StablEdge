/** 查找条里的小部件：开关、动作按钮、分隔线。Excel 的 extraToggles 也用 OfficeFindToggle。 */
import type { ReactNode } from "react";
import { ICON_BUTTON_CLASS, iconToggleClass } from "../../shared/ui/fieldControlStyles";

export interface OfficeFindToggleProps {
  active: boolean;
  label: string;
  /** 悬停提示（通常带快捷键）；不传用 label。 */
  title?: string;
  onClick: () => void;
  children: ReactNode;
}

/** 选项开关：按下态用品牌色淡染，aria-pressed 表达开关状态。 */
export function OfficeFindToggle({
  active,
  label,
  title,
  onClick,
  children,
}: OfficeFindToggleProps) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={title ?? label}
      onClick={onClick}
      onMouseDown={(event) => event.preventDefault()}
      className={`shrink-0 ${iconToggleClass(active)}`}
    >
      {children}
    </button>
  );
}

export interface OfficeFindButtonProps {
  label: string;
  title?: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}

/** 无状态动作（上一个 / 下一个 / 关闭）。按下不抢输入框焦点，连按 Enter 与连点按钮可混用。 */
export function OfficeFindButton({
  label,
  title,
  onClick,
  disabled,
  children,
}: OfficeFindButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={title ?? label}
      onClick={onClick}
      onMouseDown={(event) => event.preventDefault()}
      disabled={disabled}
      className={`shrink-0 ${ICON_BUTTON_CLASS}`}
    >
      {children}
    </button>
  );
}

export function OfficeFindDivider() {
  return <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-line" />;
}
