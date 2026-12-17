import { useRef, useState } from "react";
import type { ReactNode } from "react";
import { RotateCcw } from "../../../shared/ui/icons";
import { AutoGrowTextarea } from "../../../shared/ui/AutoGrowTextarea";
import { SettingsRowLabel } from "./SettingsRows";
import { SETTINGS_FIELD_CONTROL_CLASS } from "./settingsStyles";

/**
 * 单行文本输入：打字只改草稿，失焦或回车才提交（去掉首尾空白），Esc 放弃草稿。
 * 用不能换行的自动长高框：长命令行折行显示全，不再横向滚动被遮住。
 * 删空后显示占位符，由调用方把空值当作「用默认」；不再每敲一个字写一次，也不会一删空就弹回默认值。
 */
export function SettingsInputRow({
  title,
  description,
  value,
  placeholder,
  onCommit,
  onReset,
  resetLabel,
  resetTitle,
}: {
  title: ReactNode;
  description?: ReactNode;
  value: string;
  placeholder?: string;
  onCommit: (value: string) => void;
  onReset: () => void;
  resetLabel: string;
  resetTitle?: string;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState(value);
  const [shown, setShown] = useState(value);
  if (value !== shown) {
    // 外部值变了（恢复默认、别处改动），草稿跟着刷新。
    setShown(value);
    setDraft(value);
  }
  const commit = () => {
    const next = draft.trim();
    if (next !== value) onCommit(next);
  };

  return (
    <div className="px-4 py-3.5">
      <div className="mb-2 flex items-start justify-between gap-4">
        <SettingsRowLabel title={title} description={description} />
        <button
          type="button"
          onClick={() => {
            onReset();
            setDraft(value);
          }}
          title={resetTitle}
          className="flex shrink-0 items-center gap-1 rounded-chat-control px-2 py-1 text-caption text-fg-muted transition-colors hover:bg-chat-hover hover:text-fg-secondary"
        >
          <RotateCcw size={13} />
          {resetLabel}
        </button>
      </div>
      <AutoGrowTextarea
        singleLine
        value={draft}
        onValueChange={setDraft}
        onBlur={commit}
        onSubmit={() => textareaRef.current?.blur()}
        onKeyDown={(e) => {
          if (e.key === "Escape") setDraft(value);
        }}
        ref={textareaRef}
        placeholder={placeholder}
        spellCheck={false}
        className={`w-full font-mono text-caption ${SETTINGS_FIELD_CONTROL_CLASS}`}
      />
    </div>
  );
}
