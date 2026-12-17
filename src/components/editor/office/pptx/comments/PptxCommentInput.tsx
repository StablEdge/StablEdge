import { useState } from "react";
import { useTranslation } from "react-i18next";

import { ActionButton } from "../../../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../../../shared/ui/actionButtonConstants";
import { FIELD_TEXT_INPUT_CLASS } from "../../../../../shared/ui/fieldControlStyles";
import {
  PPTX_COMMENT_CANCEL_KEY,
  PPTX_COMMENT_INPUT_ROWS,
  PPTX_COMMENT_SUBMIT_KEY,
} from "./pptxCommentConstants";

interface PptxCommentInputProps {
  busy: boolean;
  label: string;
  submitLabel: string;
  initialText?: string;
  onSubmit: (text: string) => Promise<boolean>;
  onCancel: () => void;
}

/**
 * 批注 / 回复 / 编辑输入框：纯文本；空白或没改动不能提交；Ctrl+Enter 提交、Esc 取消；
 * 写入成功后关闭，失败保留输入。
 */
export function PptxCommentInput({
  busy,
  label,
  submitLabel,
  initialText = "",
  onSubmit,
  onCancel,
}: PptxCommentInputProps) {
  const { t } = useTranslation("editor");
  const [text, setText] = useState(initialText);
  const disabled = text.trim().length === 0 || text === initialText;
  const submit = async () => {
    if (disabled || busy) return;
    if (await onSubmit(text)) onCancel();
  };

  return (
    <div className="mt-2 flex flex-col gap-1.5" onClick={(event) => event.stopPropagation()}>
      <textarea
        autoFocus
        aria-label={label}
        placeholder={label}
        rows={PPTX_COMMENT_INPUT_ROWS}
        value={text}
        disabled={busy}
        className={`${FIELD_TEXT_INPUT_CLASS} resize-none text-caption`}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          // 输入框里的按键不冒泡到编辑器（翻页、删除对象等快捷键）。
          event.stopPropagation();
          if (event.key === PPTX_COMMENT_CANCEL_KEY) onCancel();
          if (event.key === PPTX_COMMENT_SUBMIT_KEY && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            void submit();
          }
        }}
      />
      <div className="flex justify-end gap-1.5">
        <ActionButton variant={ACTION_BUTTON_VARIANT.GHOST} onClick={onCancel}>
          {t("office.pptx.comments.cancel")}
        </ActionButton>
        <ActionButton
          variant={ACTION_BUTTON_VARIANT.PRIMARY}
          disabled={disabled || busy}
          onClick={() => void submit()}
        >
          {submitLabel}
        </ActionButton>
      </div>
    </div>
  );
}
