import { useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Check, X } from "../../../shared/ui/icons";
import type { ThreadMemoryEntry } from "../../../generated/commands";
import { ESCAPE_KEY, THREAD_MEMORY_ACTION_ICON_SIZE, THREAD_MEMORY_EDIT_ROWS } from "./constants";
import { THREAD_MEMORY_TEXT_BUTTON } from "./threadMemoryStyles";

export interface ThreadMemoryEditorProps {
  entry: ThreadMemoryEntry;
  busy: boolean;
  /** 返回 true 表示已落盘（或无需落盘），编辑态随之结束。 */
  onSave: (entry: ThreadMemoryEntry, text: string) => Promise<boolean>;
  onClose: () => void;
}

/** 编辑态：独占整个弹层，文本框撑满；Esc 只退出编辑，不让它冒泡去关弹层。 */
export function ThreadMemoryEditor({ entry, busy, onSave, onClose }: ThreadMemoryEditorProps) {
  const { t } = useTranslation("chat");
  const [draft, setDraft] = useState(entry.text);

  const save = async () => {
    if (draft.trim() === entry.text) {
      onClose();
      return;
    }
    if (await onSave(entry, draft)) onClose();
  };

  // 弹层在 window 上监听 Esc 关闭自己；React 的 stopPropagation 会停掉原生冒泡，挡在 window 之前。
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== ESCAPE_KEY || event.nativeEvent.isComposing) return;
    event.stopPropagation();
    event.preventDefault();
    onClose();
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-1.5"
      data-testid="thread-memory-editor"
      onKeyDown={onKeyDown}
    >
      <textarea
        aria-label={t("threadMemory.editLabel")}
        className="min-h-0 w-full flex-1 resize-none rounded-chat-control border border-line bg-surface-elevated px-2 py-1.5 text-caption text-fg outline-none focus:border-brand"
        rows={THREAD_MEMORY_EDIT_ROWS}
        value={draft}
        autoFocus
        onChange={(event) => setDraft(event.target.value)}
      />
      <div className="flex shrink-0 justify-end gap-1">
        <button
          type="button"
          className={`${THREAD_MEMORY_TEXT_BUTTON} text-fg-muted hover:bg-surface-active`}
          onClick={onClose}
          disabled={busy}
        >
          <X size={THREAD_MEMORY_ACTION_ICON_SIZE} />
          {t("threadMemory.cancel")}
        </button>
        <button
          type="button"
          className={`${THREAD_MEMORY_TEXT_BUTTON} bg-brand font-medium text-on-accent hover:bg-brand-hover`}
          onClick={() => void save()}
          disabled={busy || !draft.trim()}
        >
          <Check size={THREAD_MEMORY_ACTION_ICON_SIZE} />
          {t("threadMemory.save")}
        </button>
      </div>
    </div>
  );
}
