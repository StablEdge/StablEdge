import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ThreadMemoryEntry } from "../../../generated/commands";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import {
  THREAD_MEMORY_MAX_ENTRIES,
  THREAD_MEMORY_MAX_TOTAL_CHARS,
  THREAD_MEMORY_PANEL_MAX_HEIGHT,
  THREAD_MEMORY_STATUS,
} from "./constants";
import { ThreadMemoryEditor } from "./ThreadMemoryEditor";
import { ThreadMemoryRow } from "./ThreadMemoryRow";
import { threadMemoryCharCount, threadMemoryErrorKey } from "./threadMemoryText";
import type { ThreadMemoryState } from "./useThreadMemory";

export interface ThreadMemoryPanelProps {
  memory: ThreadMemoryState;
  /** 「升级为项目记忆」；不传时不显示按钮（只读对话、子代理对话）。 */
  onUpgrade?: (entry: ThreadMemoryEntry) => void;
}

const LIST_MODE_STYLE = { maxHeight: THREAD_MEMORY_PANEL_MAX_HEIGHT };
/** 编辑态把高度顶满，编辑框才有地方撑开；列表态只封顶，条目少时跟着内容缩。 */
const EDIT_MODE_STYLE = { height: THREAD_MEMORY_PANEL_MAX_HEIGHT };

/**
 * 「本对话记忆」面板正文：用量、列表、编辑与删除。高度封顶、列表内部滚动；
 * 编辑时只留正在编辑的那一条，编辑框撑满面板。入口（气泡）只负责包一层。
 */
export function ThreadMemoryPanel({ memory, onUpgrade }: ThreadMemoryPanelProps) {
  const { t } = useTranslation("chat");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  const run = async (entry: ThreadMemoryEntry, action: () => Promise<void>) => {
    setBusyId(entry.id);
    setErrorKey(null);
    try {
      await action();
      return true;
    } catch (failure: unknown) {
      setErrorKey(threadMemoryErrorKey(failure));
      return false;
    } finally {
      setBusyId(null);
    }
  };

  if (memory.status === THREAD_MEMORY_STATUS.FAILED) {
    return (
      <InlineAlert tone="danger" className="text-caption">
        {t(threadMemoryErrorKey(memory.error))}
      </InlineAlert>
    );
  }

  const { entries } = memory;
  // 条目被 Agent 删掉时编辑态自然失效，回到列表。
  const editing = entries.find((entry) => entry.id === editingId);
  return (
    <div
      className="flex min-h-0 flex-col gap-1.5"
      style={editing ? EDIT_MODE_STYLE : LIST_MODE_STYLE}
      data-testid="thread-memory-panel"
    >
      <p className="shrink-0 px-2 text-micro text-fg-subtle">
        {t("threadMemory.usage", {
          count: entries.length,
          maxEntries: THREAD_MEMORY_MAX_ENTRIES,
          chars: threadMemoryCharCount(entries),
          maxChars: THREAD_MEMORY_MAX_TOTAL_CHARS,
        })}
      </p>
      {errorKey && (
        <InlineAlert tone="warning" className="shrink-0 text-caption">
          {t(errorKey, {
            maxEntries: THREAD_MEMORY_MAX_ENTRIES,
            maxChars: THREAD_MEMORY_MAX_TOTAL_CHARS,
          })}
        </InlineAlert>
      )}
      {editing ? (
        <ThreadMemoryEditor
          key={editing.id}
          entry={editing}
          busy={busyId === editing.id}
          onSave={(target, text) => run(target, () => memory.update(target, text))}
          onClose={() => setEditingId(null)}
        />
      ) : memory.status === THREAD_MEMORY_STATUS.READY && entries.length === 0 ? (
        <p className="px-2 py-3 text-center text-caption text-fg-subtle">
          {t("threadMemory.empty")}
        </p>
      ) : (
        <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain">
          {entries.map((entry) => (
            <ThreadMemoryRow
              key={entry.id}
              entry={entry}
              busy={busyId === entry.id}
              onEdit={(target) => {
                setErrorKey(null);
                setEditingId(target.id);
              }}
              onDelete={(target) => run(target, () => memory.remove(target))}
              onUpgrade={onUpgrade}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
