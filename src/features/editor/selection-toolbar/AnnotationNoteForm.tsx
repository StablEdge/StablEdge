import { useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { quotePreview } from "../markdown-annotations/annotationChat";
import { ColorSwatch } from "../markdown-annotations/ColorSwatch";
import {
  ANNOTATION_COLORS,
  DEFAULT_ANNOTATION_COLOR,
  type AnnotationColor,
} from "../markdown-annotations/constants";

interface AnnotationNoteFormProps {
  quote: string;
  /** 确认按钮文案：随入口变（标注 / 标注并引用到对话 / 标注并新建对话）。 */
  submitLabel: string;
  onSubmit: (input: { note: string; color: AnnotationColor }) => void;
  onCancel: () => void;
}

const TEXT_BUTTON_CLASS =
  "flex h-7 items-center rounded-lg px-2.5 font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50";

/** 浮条展开成的写备注面板：原文摘录、备注输入框、颜色，Ctrl+Enter 确认，Esc 取消。 */
export function AnnotationNoteForm({
  quote,
  submitLabel,
  onSubmit,
  onCancel,
}: AnnotationNoteFormProps) {
  const { t } = useTranslation("editor");
  const [note, setNote] = useState("");
  const [color, setColor] = useState<AnnotationColor>(DEFAULT_ANNOTATION_COLOR);
  const submit = () => onSubmit({ note: note.trim(), color });
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      submit();
    }
  };
  return (
    <div className="flex w-80 flex-col gap-2 p-1.5" data-testid="editor-annotation-form">
      <p className="truncate border-l-2 border-line pl-2 text-micro text-fg-subtle">
        {quotePreview(quote)}
      </p>
      <textarea
        autoFocus
        rows={3}
        value={note}
        placeholder={t("annotations.notePlaceholder")}
        onChange={(event) => setNote(event.target.value)}
        onKeyDown={onKeyDown}
        className="w-full resize-none rounded-lg border border-line bg-surface px-2 py-1.5 text-caption text-fg outline-none focus:border-brand-500"
        data-testid="editor-annotation-note"
      />
      <div className="flex items-center gap-1">
        {ANNOTATION_COLORS.map((item) => (
          <ColorSwatch
            key={item}
            color={item}
            label={t(`annotations.color.${item}`)}
            selected={item === color}
            onClick={() => setColor(item)}
          />
        ))}
        <span className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={onCancel}
            className={`${TEXT_BUTTON_CLASS} text-fg-secondary hover:bg-surface-hover hover:text-fg`}
          >
            {t("selectionToolbar.cancel")}
          </button>
          <button
            type="button"
            onClick={submit}
            className={`${TEXT_BUTTON_CLASS} bg-brand-500 text-on-accent hover:bg-brand-600`}
            data-testid="editor-annotation-submit"
          >
            {submitLabel}
          </button>
        </span>
      </div>
    </div>
  );
}
