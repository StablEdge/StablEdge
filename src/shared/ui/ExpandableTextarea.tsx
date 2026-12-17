import { forwardRef } from "react";
import { useTranslation } from "react-i18next";
import { AutoGrowTextarea, type AutoGrowTextareaProps } from "./AutoGrowTextarea";
import { ExpandEditButton, TextLimitCount } from "./ExpandEditDialog";
import type { TextLimit } from "./textLimit";

/** 多行框主操作的说法：表单里是「添加」或「保存」。 */
export type TextareaSubmitAction = "save" | "add";

/** 多行框下方的按键提示：「Ctrl+Enter 保存 · Enter 换行」。 */
export function TextareaKeyHint({
  action,
  className,
}: {
  action: TextareaSubmitAction;
  className?: string;
}) {
  const { t } = useTranslation("common");
  return (
    <span className={`min-w-0 text-micro text-fg-subtle ${className ?? ""}`}>
      {t(`textInput.hint.${action}`)}
    </span>
  );
}

export interface ExpandableTextareaProps extends Omit<AutoGrowTextareaProps, "singleLine"> {
  /** 下方按键提示用哪个动词；不给不显示提示。 */
  submitAction?: TextareaSubmitAction;
  /** 给了就在右上角放「展开编辑」，弹窗标题用它。 */
  expandTitle?: string;
  /** 计数上限：弹窗底部总是显示；`showCount` 时多行框下方也显示。 */
  limit?: TextLimit;
  showCount?: boolean;
  monospace?: boolean;
  /** 外层容器 class（默认占满宽度）。 */
  wrapperClassName?: string;
}

/**
 * 自动长高的多行框 + 可选的「展开编辑」按钮 + 下方的按键提示与计数。
 * 弹窗「确定」只调 `onValueChange` 写回草稿，保存仍走调用方原来的保存方式。
 */
export const ExpandableTextarea = forwardRef<HTMLTextAreaElement, ExpandableTextareaProps>(
  function ExpandableTextarea(
    {
      submitAction,
      expandTitle,
      limit,
      showCount = false,
      monospace = false,
      wrapperClassName,
      className,
      value,
      onValueChange,
      ...props
    },
    ref,
  ) {
    const expandable = expandTitle !== undefined;
    const footer = submitAction !== undefined || (showCount && limit);
    return (
      <div className={`min-w-0 space-y-1 ${wrapperClassName ?? "w-full"}`}>
        <div className="relative">
          <AutoGrowTextarea
            {...props}
            ref={ref}
            value={value}
            onValueChange={onValueChange}
            className={`${className ?? ""} ${monospace ? "font-mono" : ""} ${expandable ? "pr-9" : ""}`}
          />
          {expandTitle !== undefined && (
            <ExpandEditButton
              value={value}
              title={expandTitle}
              limit={limit}
              readOnly={props.readOnly}
              disabled={props.disabled}
              monospace={monospace}
              placeholder={props.placeholder}
              onApply={onValueChange}
              className="absolute right-1.5 top-1.5"
            />
          )}
        </div>
        {footer && (
          <div className="flex items-center justify-between gap-3">
            {submitAction && !props.readOnly ? <TextareaKeyHint action={submitAction} /> : <span />}
            {showCount && limit && (
              <TextLimitCount value={value} limit={limit} className="text-micro" />
            )}
          </div>
        )}
      </div>
    );
  },
);
