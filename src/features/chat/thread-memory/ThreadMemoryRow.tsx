import { useRef, useState } from "react";
import { Tooltip } from "antd";
import { useTranslation } from "react-i18next";
import { ArrowUpCircle, Pencil, Trash2 } from "../../../shared/ui/icons";
import type { ThreadMemoryEntry } from "../../../generated/commands";
import {
  THREAD_MEMORY_ACTION_ICON_SIZE,
  THREAD_MEMORY_FULL_TEXT_ENTER_DELAY_S,
  THREAD_MEMORY_FULL_TEXT_MAX_HEIGHT_PX,
  THREAD_MEMORY_FULL_TEXT_MAX_WIDTH_PX,
  THREAD_MEMORY_PREVIEW_CLAMP_CLASS,
} from "./constants";
import { THREAD_MEMORY_ICON_BUTTON, THREAD_MEMORY_TEXT_BUTTON } from "./threadMemoryStyles";

/** 全文浮层：长文本在浮层内部滚动，不再撑高整个弹层。 */
const FULL_TEXT_STYLES = {
  root: { maxWidth: THREAD_MEMORY_FULL_TEXT_MAX_WIDTH_PX },
  container: { maxHeight: THREAD_MEMORY_FULL_TEXT_MAX_HEIGHT_PX, overflowY: "auto" as const },
};

export interface ThreadMemoryRowProps {
  entry: ThreadMemoryEntry;
  busy: boolean;
  onEdit: (entry: ThreadMemoryEntry) => void;
  onDelete: (entry: ThreadMemoryEntry) => Promise<boolean>;
  onUpgrade?: (entry: ThreadMemoryEntry) => void;
}

/** 一条本对话记忆：默认折叠成几行，被截断时悬停看全文；删除先在行内确认一次。 */
export function ThreadMemoryRow({
  entry,
  busy,
  onEdit,
  onDelete,
  onUpgrade,
}: ThreadMemoryRowProps) {
  const { t } = useTranslation("chat");
  const [confirming, setConfirming] = useState(false);
  const [clamped, setClamped] = useState(false);
  const textRef = useRef<HTMLParagraphElement>(null);

  const remove = async () => {
    if (await onDelete(entry)) setConfirming(false);
  };

  // 只有真被截断才弹全文；量在悬停时做，宽度变了（窗口缩放）也能跟上。
  const measure = () => {
    const node = textRef.current;
    if (node) setClamped(node.scrollHeight > node.clientHeight);
  };

  return (
    <li
      className="group rounded-chat-control px-2 py-1.5 hover:bg-surface-hover"
      data-testid="thread-memory-row"
    >
      <div className="flex items-start gap-2">
        <Tooltip
          title={
            clamped ? (
              <span className="whitespace-pre-wrap break-words" data-testid="thread-memory-full">
                {entry.text}
              </span>
            ) : undefined
          }
          placement="topLeft"
          mouseEnterDelay={THREAD_MEMORY_FULL_TEXT_ENTER_DELAY_S}
          styles={FULL_TEXT_STYLES}
        >
          <p
            ref={textRef}
            onMouseEnter={measure}
            className={`${THREAD_MEMORY_PREVIEW_CLAMP_CLASS} min-w-0 flex-1 whitespace-pre-wrap break-words text-caption text-fg-secondary`}
          >
            {entry.text}
          </p>
        </Tooltip>
        <span className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            className={THREAD_MEMORY_ICON_BUTTON}
            aria-label={t("threadMemory.edit")}
            title={t("threadMemory.edit")}
            onClick={() => {
              setConfirming(false);
              onEdit(entry);
            }}
            disabled={busy}
          >
            <Pencil size={THREAD_MEMORY_ACTION_ICON_SIZE} />
          </button>
          {onUpgrade && (
            <button
              type="button"
              className={THREAD_MEMORY_ICON_BUTTON}
              aria-label={t("threadMemory.upgrade")}
              title={t("threadMemory.upgradeHint")}
              onClick={() => onUpgrade(entry)}
              disabled={busy}
            >
              <ArrowUpCircle size={THREAD_MEMORY_ACTION_ICON_SIZE} />
            </button>
          )}
          <button
            type="button"
            className={`${THREAD_MEMORY_ICON_BUTTON} hover:text-danger`}
            aria-label={t("threadMemory.delete")}
            title={t("threadMemory.delete")}
            onClick={() => setConfirming(true)}
            disabled={busy}
          >
            <Trash2 size={THREAD_MEMORY_ACTION_ICON_SIZE} />
          </button>
        </span>
      </div>
      {confirming && (
        <div className="mt-1 flex items-center justify-end gap-1 text-caption text-fg-muted">
          <span className="mr-auto">{t("threadMemory.confirmDelete")}</span>
          <button
            type="button"
            className={`${THREAD_MEMORY_TEXT_BUTTON} hover:bg-surface-active`}
            onClick={() => setConfirming(false)}
            disabled={busy}
          >
            {t("threadMemory.cancel")}
          </button>
          <button
            type="button"
            className={`${THREAD_MEMORY_TEXT_BUTTON} bg-danger-soft text-danger hover:opacity-90`}
            onClick={() => void remove()}
            disabled={busy}
          >
            {t("threadMemory.confirmDeleteAction")}
          </button>
        </div>
      )}
    </li>
  );
}
