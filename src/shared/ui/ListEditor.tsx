import { useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Plus, X } from "./icons";
import { ActionButton } from "./ActionButton";
import { AutoGrowTextarea } from "./AutoGrowTextarea";
import {
  CHIP_SEPARATOR_RE,
  hasMultipleEntries,
  mergeEntries,
  splitEntries,
} from "./listEditorItems";

const ICON_SIZE = 14;
const CHIP_ICON_SIZE = 10;
const INPUT_CLASS =
  "min-w-0 rounded-chat-control bg-chat-field px-2.5 py-1.5 text-caption text-fg outline-none transition-colors placeholder:text-fg-subtle focus:bg-chat-field-focus disabled:opacity-50";
const ITEM_CLASS = "flex items-start gap-1 rounded-chat-control bg-chat-inset px-2 py-1";
const ITEM_TEXT_CLASS =
  "min-w-0 flex-1 whitespace-pre-wrap break-words text-left text-caption text-fg disabled:cursor-default";
const CHIP_CLASS =
  "inline-flex max-w-full items-center gap-1 break-all rounded-chat-tag bg-chat-inset px-1.5 text-micro";
const REMOVE_BUTTON_CLASS =
  "shrink-0 rounded p-0.5 text-fg-muted transition-colors hover:text-danger disabled:opacity-40";

export type ListEditorVariant = "list" | "chips";

export interface ListEditorProps {
  value: readonly string[];
  onChange: (next: string[]) => void;
  /** `list`：一行一条、可就地编辑；`chips`：标签外观（记忆标签），逗号或 Enter 确认。 */
  variant?: ListEditorVariant;
  /** 不合格时返回错误文案：条目照样留在列表里，就地标红并显示原因。 */
  validate?: (item: string) => string | null;
  /** 条数上限：显示「n/上限」，到上限后不能再加。 */
  max?: number;
  placeholder?: string;
  /** 顶部输入框的可读名（二选一）。 */
  ariaLabel?: string;
  ariaLabelledBy?: string;
  disabled?: boolean;
  monospace?: boolean;
  /** 除换行外的分隔符；`chips` 默认中英文逗号。 */
  separator?: RegExp;
  /** 列表为空时的说明（只用于 `list`）。 */
  emptyText?: ReactNode;
  /** 输入框失焦时把没按 Enter 的内容也加进去（默认开），免得点外层「保存」时丢了。 */
  commitOnBlur?: boolean;
  testId?: string;
  className?: string;
}

/**
 * 逐条编辑的列表：顶部占满整行的输入框加「添加」，Enter 添加；粘贴多行时拆成多条一次加入
 * （去掉空行和重复）。每条完整显示、自动换行，点一下就地编辑（Enter 确认、Esc 取消、删空即删除）。
 * 值是 `string[]`，存储格式由调用方决定。
 */
export function ListEditor({
  value,
  onChange,
  variant = "list",
  validate,
  max,
  placeholder,
  ariaLabel,
  ariaLabelledBy,
  disabled = false,
  monospace = false,
  separator,
  emptyText,
  commitOnBlur = true,
  testId,
  className,
}: ListEditorProps) {
  const { t } = useTranslation("common");
  const chips = variant === "chips";
  const sep = separator ?? (chips ? CHIP_SEPARATOR_RE : undefined);
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ index: number; text: string } | null>(null);
  // 编辑框 Enter / Esc 之后卸载还会触发一次 blur：用 ref 记住这次编辑已经了结。
  const editingRef = useRef<number | null>(null);
  const full = max !== undefined && value.length >= max;
  const mono = monospace ? "font-mono" : "";

  const commit = (entries: string[]) => {
    if (entries.length === 0) return true;
    const { next, duplicates, overflow } = mergeEntries(value, entries, max);
    if (next.length !== value.length) onChange(next);
    if (overflow > 0) setNotice(t("listEditor.full", { max }));
    else if (duplicates.length > 0) setNotice(t("listEditor.duplicate", { item: duplicates[0] }));
    else setNotice(null);
    return overflow === 0;
  };

  const addDraft = () => {
    if (commit(splitEntries(draft, sep))) setDraft("");
  };

  const changeDraft = (text: string) => {
    if (sep && sep.test(text)) {
      const parts = text.split(sep);
      const rest = parts.pop() ?? "";
      commit(splitEntries(parts.join("\n")));
      setDraft(rest.trimStart());
      return;
    }
    setDraft(text);
  };

  const pasteDraft = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const text = event.clipboardData.getData("text");
    if (!hasMultipleEntries(text, sep)) return;
    event.preventDefault();
    commit(splitEntries(text, sep));
  };

  const draftKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (chips && event.key === "Backspace" && draft === "" && value.length > 0) {
      onChange(value.slice(0, -1));
    }
  };

  const remove = (index: number) => {
    setNotice(null);
    onChange(value.filter((_, i) => i !== index));
  };

  const startEdit = (index: number) => {
    editingRef.current = index;
    setEditing({ index, text: value[index] ?? "" });
  };

  const finishEdit = (apply: boolean) => {
    if (!editing || editingRef.current !== editing.index) return;
    editingRef.current = null;
    const { index } = editing;
    const text = editing.text.trim();
    setEditing(null);
    if (!apply || text === value[index]) return;
    if (!text) {
      remove(index);
    } else if (value.includes(text)) {
      setNotice(t("listEditor.duplicate", { item: text }));
    } else {
      setNotice(null);
      onChange(value.map((item, i) => (i === index ? text : item)));
    }
  };

  const errors = validate ? value.map((item) => validate(item)) : [];
  const firstError = errors.find((error): error is string => Boolean(error));

  const draftBox = (
    <AutoGrowTextarea
      singleLine
      value={draft}
      onValueChange={changeDraft}
      onSubmit={addDraft}
      onPaste={pasteDraft}
      onKeyDown={draftKeyDown}
      onBlur={() => {
        if (commitOnBlur && draft.trim()) addDraft();
      }}
      disabled={disabled || full}
      spellCheck={false}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabel ? undefined : ariaLabelledBy}
      placeholder={
        full
          ? t("listEditor.full", { max })
          : (placeholder ?? t(chips ? "listEditor.chipsPlaceholder" : "listEditor.placeholder"))
      }
      className={
        chips
          ? `min-w-[8rem] flex-1 bg-transparent py-0.5 text-caption text-fg outline-none placeholder:text-fg-subtle ${mono}`
          : `${INPUT_CLASS} flex-1 ${mono}`
      }
    />
  );

  const meta = (notice || (chips && firstError) || max !== undefined) && (
    <div className="flex items-start justify-between gap-3 text-micro">
      <span className={notice ? "text-warning" : "text-danger"} aria-live="polite">
        {notice ?? (chips ? firstError : null)}
      </span>
      {max !== undefined && (
        <span
          data-testid="list-editor-count"
          className={`shrink-0 tabular-nums ${full ? "text-warning" : "text-fg-subtle"}`}
        >
          {t("listEditor.count", { used: value.length, max })}
        </span>
      )}
    </div>
  );

  if (chips) {
    return (
      <div className={`min-w-0 space-y-1 ${className ?? ""}`} data-testid={testId}>
        <div className="flex flex-wrap items-center gap-1.5 rounded-chat-control bg-chat-field px-2 py-1 transition-colors focus-within:bg-chat-field-focus">
          {value.map((item, index) => (
            <span
              key={item}
              title={errors[index] ?? undefined}
              data-invalid={errors[index] ? "true" : undefined}
              className={`${CHIP_CLASS} ${mono} ${errors[index] ? "text-danger ring-1 ring-danger" : "text-fg"}`}
            >
              {item}
              <button
                type="button"
                disabled={disabled}
                aria-label={t("listEditor.remove", { item })}
                onClick={() => remove(index)}
                className={REMOVE_BUTTON_CLASS}
              >
                <X size={CHIP_ICON_SIZE} aria-hidden="true" />
              </button>
            </span>
          ))}
          {draftBox}
        </div>
        {meta}
      </div>
    );
  }

  return (
    <div className={`min-w-0 space-y-2 ${className ?? ""}`} data-testid={testId}>
      <div className="flex items-start gap-2">
        {draftBox}
        <ActionButton
          icon={<Plus size={ICON_SIZE} aria-hidden="true" />}
          disabled={disabled || full || !draft.trim()}
          onClick={addDraft}
        >
          {t("listEditor.add")}
        </ActionButton>
      </div>
      {meta}
      {value.length === 0 ? (
        emptyText ? (
          <div className="text-caption text-fg-subtle">{emptyText}</div>
        ) : null
      ) : (
        <ul className="space-y-1">
          {value.map((item, index) => (
            <li
              key={item}
              data-testid="list-editor-item"
              data-invalid={errors[index] ? "true" : undefined}
            >
              <div className={`${ITEM_CLASS} ${errors[index] ? "ring-1 ring-danger" : ""}`}>
                {editing?.index === index ? (
                  <AutoGrowTextarea
                    singleLine
                    autoFocus
                    value={editing.text}
                    onValueChange={(text) => setEditing({ index, text })}
                    onSubmit={() => finishEdit(true)}
                    onBlur={() => finishEdit(true)}
                    onKeyDown={(event) => {
                      if (event.key !== "Escape") return;
                      event.preventDefault();
                      event.stopPropagation();
                      finishEdit(false);
                    }}
                    spellCheck={false}
                    aria-label={t("listEditor.edit", { item })}
                    className={`min-w-0 flex-1 bg-transparent text-caption text-fg outline-none ${mono}`}
                  />
                ) : (
                  <button
                    type="button"
                    disabled={disabled}
                    title={t("listEditor.editHint")}
                    aria-label={t("listEditor.edit", { item })}
                    onClick={() => startEdit(index)}
                    className={`${ITEM_TEXT_CLASS} ${mono}`}
                  >
                    {item}
                  </button>
                )}
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={t("listEditor.remove", { item })}
                  title={t("listEditor.remove", { item })}
                  onClick={() => remove(index)}
                  className={REMOVE_BUTTON_CLASS}
                >
                  <X size={ICON_SIZE} aria-hidden="true" />
                </button>
              </div>
              {errors[index] && (
                <p role="alert" className="mt-0.5 px-2 text-micro text-danger">
                  {errors[index]}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
