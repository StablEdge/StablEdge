import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import {
  ACTION_BUTTON_BASE_CLASS,
  ACTION_BUTTON_VARIANT,
  ACTION_BUTTON_VARIANT_CLASS,
  type ActionButtonVariant,
} from "./actionButtonConstants";
import { ToolbarLabel } from "./toolbar/ResponsiveToolbar";
import { useToolbarLayout } from "./toolbar/toolbarLayoutContext";

export interface ActionButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  /** 档位：soft（默认）/ primary / danger / ghost，均无描边。 */
  variant?: ActionButtonVariant;
  /** 文字前的图标（lucide 等），自动 aria-hidden 由调用方负责。 */
  icon?: ReactNode;
  children?: ReactNode;
  /** 文字后面始终显示的内容（如计数角标），工具条收起文字时也不隐藏。 */
  trailing?: ReactNode;
}

/**
 * 通用操作按钮（设计稿 11-03 第七节）：浅底色、无描边、悬停变亮。
 * 不可用的操作由调用方直接不渲染，不要渲染成灰着点不动的按钮（disabled 只用于提交中）。
 *
 * 放在 ResponsiveToolbar 里且带图标时，文字随工具条收起（只显示图标，读屏仍读得到）；
 * 收起时调用方没给 title、文字又是字符串的，用文字本身做悬停提示。
 */
export const ActionButton = forwardRef<HTMLButtonElement, ActionButtonProps>(function ActionButton(
  { variant = ACTION_BUTTON_VARIANT.SOFT, icon, children, trailing, className, title, ...props },
  ref,
) {
  const toolbar = useToolbarLayout();
  const collapsible = toolbar !== null && Boolean(icon) && children != null;
  const fallbackTitle =
    collapsible && toolbar?.compact === true && typeof children === "string" ? children : undefined;
  return (
    <button
      {...props}
      ref={ref}
      type="button"
      title={title ?? fallbackTitle}
      data-variant={variant}
      className={`${ACTION_BUTTON_BASE_CLASS} ${ACTION_BUTTON_VARIANT_CLASS[variant]} ${className ?? ""}`}
    >
      {icon}
      {collapsible ? <ToolbarLabel>{children}</ToolbarLabel> : children}
      {trailing}
    </button>
  );
});
