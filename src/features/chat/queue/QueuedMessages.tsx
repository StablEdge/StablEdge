import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Pause, Play, Trash2 } from "../../../shared/ui/icons";
import type { QueuedMessagesControls } from "./useQueuedMessages";
import { QueuedEditor } from "./QueuedEditor";
import { QueuedRow } from "./QueuedRow";
import { QUEUE_ROW_ATTR, dropLineFor, useQueueReorder } from "./useQueueReorder";
import { COMPOSER_BLEED_X_CLASS, COMPOSER_INSET_X_CLASS } from "../composer/composerClasses";
import {
  queuedMessagesFor,
  useQueuedMessageStore,
  type QueuedMessage,
} from "../../../stores/queuedMessageStore";

const HEADER_BUTTON =
  "inline-flex shrink-0 items-center gap-1 rounded-chat-control px-1.5 py-0.5 text-micro font-medium text-fg-muted transition-colors enabled:hover:bg-chat-inset enabled:hover:text-fg disabled:cursor-not-allowed disabled:opacity-40";
/** 最右侧的头部按钮：抵掉内边距（px-1.5），文字贴右内容线（行内按钮组见 `QueuedRow`）。 */
const HEADER_END_OFFSET = "-mr-1.5";
/** 队列与下方输入框同底、接成一体；列表与输入框之间只用一条极淡分隔线。 */
const QUEUE_FRAME_CLASS = "rounded-t-chat-composer border-b border-chat-divider bg-chat-composer";
const QUEUE_HEADER_CLASS = `flex items-center gap-1.5 py-1.5 ${COMPOSER_INSET_X_CLASS}`;
/** 列表最多占的高度，超出后在列表内部滚动，输入框不会被顶出视口。 */
const LIST_MAX_HEIGHT = "max-h-[min(14rem,35vh)]";

/**
 * 贴在输入框上沿的预发送队列（挂在 `ChatComposer` 的 `attachedTop`）：
 * 每行显示与气泡同款的 chip 预览；按住把手拖动排序；悬停出现「发送 / 编辑 / 删除」；
 * 编辑时原位展开成与主输入框同一个编辑组件。头部常驻状态与「暂停 / 继续」「清空」。
 * 「插话中」的项已交给 sidecar、撤不回：不能发送 / 编辑 / 删除，「清空」也保留它。
 */
export function QueuedMessages({
  threadId,
  queue: controls,
}: {
  threadId: string | null;
  queue: QueuedMessagesControls;
}) {
  const { t } = useTranslation("chat");
  const queue = useQueuedMessageStore((state) => queuedMessagesFor(state, threadId));
  const paused = useQueuedMessageStore((state) =>
    threadId ? Boolean(state.pausedByThread[threadId]) : false,
  );
  const setPaused = useQueuedMessageStore((state) => state.setPaused);
  const editingId = useQueuedMessageStore((state) =>
    threadId ? state.editingByThread[threadId] : undefined,
  );
  const clear = useQueuedMessageStore((state) => state.clear);
  const steeringIds = useQueuedMessageStore((state) =>
    threadId ? state.steeringByThread[threadId] : undefined,
  );
  if (!threadId || queue.length === 0) return null;
  const steeringCount = queue.filter((item) => steeringIds?.[item.id]).length;

  const resume = () => {
    setPaused(threadId, false);
    // 空闲时没有「一轮结束」来触发调度，继续 = 立刻发出队首，后面的照常接力；
    // 队首正在编辑时不能拿原文抢发，交给调度等编辑结束再发。
    if (!controls.canSendNow) return;
    if (editingId === queue[0].id) controls.sendNext();
    else controls.sendNow(queue[0].id);
  };

  return (
    <div
      className={QUEUE_FRAME_CLASS}
      data-testid="queued-messages"
      data-paused={paused ? "" : undefined}
    >
      <div className={`${QUEUE_HEADER_CLASS} ${paused ? "text-fg-secondary" : "text-fg-subtle"}`}>
        {paused && <Pause size={12} className="shrink-0" aria-hidden />}
        <p className="min-w-0 flex-1 truncate text-micro" role="status">
          {paused
            ? t("queue.pausedCount", { count: queue.length })
            : t("queue.pending", { count: queue.length })}
        </p>
        <button
          type="button"
          className={HEADER_BUTTON}
          onClick={paused ? resume : () => setPaused(threadId, true)}
          data-testid="queued-toggle-pause"
        >
          {paused ? <Play size={12} /> : <Pause size={12} />}
          {paused ? t("queue.resume") : t("queue.pause")}
        </button>
        <button
          type="button"
          className={`${HEADER_BUTTON} ${HEADER_END_OFFSET} enabled:hover:text-danger`}
          onClick={() => clear(threadId)}
          disabled={steeringCount === queue.length}
          title={steeringCount > 0 ? t("queue.clearKeepsSteering") : undefined}
          data-testid="queued-clear"
        >
          <Trash2 size={12} />
          {t("queue.clear")}
        </button>
      </div>
      <QueuedList threadId={threadId} queue={queue} controls={controls} />
    </div>
  );
}

function QueuedList({
  threadId,
  queue,
  controls,
}: {
  threadId: string;
  queue: QueuedMessage[];
  controls: QueuedMessagesControls;
}) {
  const move = useQueuedMessageStore((state) => state.move);
  // 编辑态放在 store：调度要据此按住这一条及其后续，组件本地 state 它看不到。
  const editingId = useQueuedMessageStore((state) => state.editingByThread[threadId]);
  const beginEdit = useQueuedMessageStore((state) => state.beginEdit);
  const endEdit = useQueuedMessageStore((state) => state.endEdit);
  // 面板卸载（关标签、切对话）等同取消编辑，否则这一条及其后续会一直被按住。
  useEffect(
    () => () => {
      const id = useQueuedMessageStore.getState().editingByThread[threadId];
      if (id) useQueuedMessageStore.getState().endEdit(threadId, id);
    },
    [threadId],
  );
  const ids = queue.map((item) => item.id);
  const { listRef, drag, startDrag } = useQueueReorder(ids, (id, to) => move(threadId, id, to));

  return (
    <ul
      ref={listRef}
      className={`${LIST_MAX_HEIGHT} space-y-0.5 overflow-y-auto pb-1.5 ${COMPOSER_INSET_X_CLASS}`}
    >
      {queue.map((item, index) =>
        item.id === editingId ? (
          <li
            key={item.id}
            {...{ [QUEUE_ROW_ATTR]: item.id }}
            className={`py-0.5 ${COMPOSER_BLEED_X_CLASS}`}
          >
            <QueuedEditor
              threadId={threadId}
              item={item}
              onDone={() => endEdit(threadId, item.id)}
            />
          </li>
        ) : (
          <QueuedRow
            key={item.id}
            threadId={threadId}
            item={item}
            index={index}
            dropLine={dropLineFor(ids, drag, index)}
            dragging={drag?.id === item.id}
            controls={controls}
            onEdit={() => beginEdit(threadId, item.id)}
            onHandlePointerDown={startDrag(item.id)}
          />
        ),
      )}
    </ul>
  );
}
