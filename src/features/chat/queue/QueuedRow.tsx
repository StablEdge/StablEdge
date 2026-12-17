import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUp, CornerDownLeft, GripVertical, Pencil, Trash2 } from "../../../shared/ui/icons";
import type { QueuedMessagesControls } from "./useQueuedMessages";
import { QUEUE_ROW_ATTR } from "./useQueueReorder";
import { renderUserContent } from "../../../components/Chat/UserMessageContent";
import { splitLeadingQuoteBlock } from "../../../components/Chat/messageText";
import { COMPOSER_LINE_HEIGHT } from "../../../components/Chat/chatInput";
import { COMPOSER_BLEED_ROW_CLASS } from "../composer/composerClasses";
import { useQueuedMessageStore, type QueuedMessage } from "../../../stores/queuedMessageStore";

const ICON_BUTTON =
  "shrink-0 rounded-chat-control p-1 text-fg-muted transition-colors hover:bg-chat-inset hover:text-fg disabled:opacity-40";
/** 行内按钮组：抵掉最后一个按钮的内边距（p-1），图标贴右内容线。 */
const ROW_ACTIONS_END_OFFSET = "-mr-1";
/** 悬停 / 键盘聚焦时才出现的行内控件。 */
const REVEAL_ON_HOVER = "opacity-0 group-hover:opacity-100 focus-within:opacity-100";
/** 序号和拖动把手共用一格：悬停或把手聚焦时序号让位。 */
const HIDE_ON_HOVER = "group-hover:opacity-0 peer-focus:opacity-0";
const DROP_LINE = "pointer-events-none absolute inset-x-1 h-0.5 rounded-full bg-brand";
/**
 * 左边：序号贴左内容线（和头部文字、占位文字、回形针同一条），正文紧跟序号列（w-4 + gap-1）；
 * 右边：最后一个图标贴右内容线。悬停底色往两侧出一档。
 */
const QUEUE_ROW_CLASS = [
  "group relative flex items-center gap-1 rounded-chat-control py-0.5 hover:bg-chat-inset",
  COMPOSER_BLEED_ROW_CLASS,
].join(" ");

/** 预发送队列的一行（`QueuedMessages` 列表里非编辑态的项）：序号 / 把手、预览、悬停操作。 */
export function QueuedRow({
  threadId,
  item,
  index,
  dropLine,
  dragging,
  controls,
  onEdit,
  onHandlePointerDown,
}: {
  threadId: string;
  item: QueuedMessage;
  index: number;
  dropLine: "top" | "bottom" | null;
  dragging: boolean;
  controls: QueuedMessagesControls;
  onEdit: () => void;
  onHandlePointerDown: (event: ReactPointerEvent) => void;
}) {
  const { t } = useTranslation("chat");
  const remove = useQueuedMessageStore((state) => state.remove);
  const steering = useQueuedMessageStore((state) =>
    Boolean(state.steeringByThread[threadId]?.[item.id]),
  );
  const { quote, rest } = splitLeadingQuoteBlock(item.options.content);
  const { canSendNow, canForceSend } = controls;
  const lockedHint = steering ? t("queue.steeringLocked") : undefined;
  // 生成中点击 = 静默插话（不打断），Shift+点击 = 停止并发送；空闲时两者都是直接发送。
  const sendLabel = canForceSend ? t("queue.steer") : t("queue.sendNow");
  const onSendClick = (event: ReactMouseEvent) =>
    event.shiftKey ? controls.forceSend(item.id) : controls.steerOrSend(item.id);

  return (
    <li
      {...{ [QUEUE_ROW_ATTR]: item.id }}
      className={`${QUEUE_ROW_CLASS} ${dragging ? "opacity-50" : ""}`}
      title={lockedHint}
      data-testid="queued-row"
      data-steering={steering ? "" : undefined}
    >
      {dropLine && (
        <span
          aria-hidden
          data-testid="queued-drop-line"
          className={`${DROP_LINE} ${dropLine === "top" ? "-top-px" : "-bottom-px"}`}
        />
      )}
      <span className="relative w-4 shrink-0">
        <button
          type="button"
          aria-label={t("queue.dragHandle")}
          title={t("queue.dragHandle")}
          onPointerDown={onHandlePointerDown}
          className={`peer absolute inset-0 flex cursor-grab touch-none items-center rounded text-fg-subtle active:cursor-grabbing ${REVEAL_ON_HOVER}`}
        >
          <GripVertical size={13} />
        </button>
        <span className={`block text-micro tabular-nums text-fg-subtle ${HIDE_ON_HOVER}`}>
          {index + 1}
        </span>
      </span>
      <div
        className="min-w-0 flex-1 truncate text-body text-fg-secondary"
        style={{ lineHeight: COMPOSER_LINE_HEIGHT }}
        title={lockedHint ? `${rest}\n${lockedHint}` : rest}
        onDoubleClick={steering ? undefined : onEdit}
      >
        {quote && <span className="mr-1 text-fg-subtle">“{quote}”</span>}
        {renderUserContent(rest)}
      </div>
      {steering && (
        <span
          className="shrink-0 text-micro text-fg-subtle"
          title={lockedHint}
          data-testid="queued-steering"
        >
          {t("queue.steering")}
        </span>
      )}
      <div className={`flex shrink-0 items-center ${ROW_ACTIONS_END_OFFSET} ${REVEAL_ON_HOVER}`}>
        {(canSendNow || canForceSend) && !steering && (
          <button
            type="button"
            aria-label={sendLabel}
            title={canForceSend ? `${sendLabel}\n${t("queue.forceSendHint")}` : sendLabel}
            onClick={onSendClick}
            className={ICON_BUTTON}
          >
            <ArrowUp size={14} strokeWidth={2.5} />
          </button>
        )}
        {canForceSend && !steering && (
          <button
            type="button"
            aria-label={t("queue.forceSend")}
            title={t("queue.forceSend")}
            onClick={() => controls.forceSend(item.id)}
            className={ICON_BUTTON}
            data-testid="queued-force-send"
          >
            <CornerDownLeft size={13} />
          </button>
        )}
        {/* 与发送按钮一致：插话中不渲染，改 / 删只动本地，sidecar 注入的仍是原文。 */}
        {!steering && (
          <button
            type="button"
            aria-label={t("queue.edit")}
            title={t("queue.edit")}
            onClick={onEdit}
            className={ICON_BUTTON}
          >
            <Pencil size={13} />
          </button>
        )}
        {!steering && (
          <button
            type="button"
            aria-label={t("queue.remove")}
            title={t("queue.remove")}
            onClick={() => remove(threadId, item.id)}
            className={`${ICON_BUTTON} hover:text-danger`}
          >
            <Trash2 size={13} />
          </button>
        )}
      </div>
    </li>
  );
}
