import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { renderUserContent } from "../../../components/Chat/UserMessageContent";
import { splitLeadingQuoteBlock } from "../../../components/Chat/messageText";
import { AlertCircle, Pencil, RotateCcw, Trash2 } from "../../../shared/ui/icons";
import { OUTBOX_STATUS, outboxReasonKey } from "./constants";
import { outboxItemsFor, useOutboxStore, type OutboxItem } from "./outboxStore";

const FRAME_CLASS = "rounded-t-chat-composer border-b border-chat-divider bg-chat-composer";
const HEADER_CLASS = "flex items-center gap-1.5 px-2.5 pt-1.5 text-danger";
const ROW_CLASS = "flex items-start gap-1 rounded-chat-control px-1 py-0.5 hover:bg-chat-inset";
const ACTION_CLASS =
  "inline-flex shrink-0 items-center gap-1 rounded-chat-control px-1.5 py-0.5 text-micro font-medium text-fg-muted transition-colors enabled:hover:bg-chat-inset enabled:hover:text-fg disabled:cursor-not-allowed disabled:opacity-40";
/** 正文只露前两行，完整内容点「编辑」回到输入框里看。 */
const PREVIEW_CLASS = "line-clamp-2 min-w-0 flex-1 break-words text-body text-fg-secondary";
const LIST_MAX_HEIGHT = "max-h-[min(12rem,30vh)]";

export interface UnsentMessagesActions {
  /** 生成中不能重发（会撞上本对话的在途流）。 */
  canResend: boolean;
  resend: (item: OutboxItem) => void;
  edit: (item: OutboxItem) => void;
  remove: (item: OutboxItem) => void;
}

/** 只列 failed：pending 是正在发的那条，确认送达前不打扰。 */
export function useUnsentItems(threadId: string | null): OutboxItem[] {
  const items = useOutboxStore((state) => outboxItemsFor(state, threadId));
  return useMemo(() => items.filter((item) => item.status === OUTBOX_STATUS.FAILED), [items]);
}

/**
 * 输入框上沿的「未发出」条（Q-286-3），排在预发送队列前面、同款样式：每条显示正文前两行、
 * 没发出的原因和「重发 / 编辑 / 删除」。
 */
export function UnsentMessages({
  items,
  actions,
}: {
  items: OutboxItem[];
  actions: UnsentMessagesActions;
}) {
  const { t } = useTranslation("chat");
  if (items.length === 0) return null;
  return (
    <div className={FRAME_CLASS} data-testid="unsent-messages">
      <p className={HEADER_CLASS} role="status">
        <AlertCircle size={12} className="shrink-0" aria-hidden />
        <span className="text-micro font-medium">{t("outbox.title")}</span>
      </p>
      <ul className={`${LIST_MAX_HEIGHT} space-y-0.5 overflow-y-auto px-1.5 pb-1.5`}>
        {items.map((item) => (
          <UnsentRow key={item.id} item={item} actions={actions} />
        ))}
      </ul>
    </div>
  );
}

function UnsentRow({ item, actions }: { item: OutboxItem; actions: UnsentMessagesActions }) {
  const { t } = useTranslation("chat");
  const { quote, rest } = splitLeadingQuoteBlock(item.draftText);
  return (
    <li className={ROW_CLASS} data-testid="unsent-row" data-error-code={item.errorCode ?? ""}>
      <div className="min-w-0 flex-1">
        <div className={PREVIEW_CLASS} title={rest}>
          {quote && <span className="mr-1 text-fg-subtle">“{quote}”</span>}
          {renderUserContent(rest)}
        </div>
        <p className="text-micro text-fg-subtle">{t(outboxReasonKey(item.errorCode))}</p>
      </div>
      <div className="flex shrink-0 items-center">
        <button
          type="button"
          className={ACTION_CLASS}
          disabled={!actions.canResend}
          onClick={() => actions.resend(item)}
          data-testid="unsent-resend"
        >
          <RotateCcw size={12} />
          {t("outbox.resend")}
        </button>
        <button
          type="button"
          className={ACTION_CLASS}
          onClick={() => actions.edit(item)}
          data-testid="unsent-edit"
        >
          <Pencil size={12} />
          {t("outbox.edit")}
        </button>
        <button
          type="button"
          className={`${ACTION_CLASS} enabled:hover:text-danger`}
          onClick={() => actions.remove(item)}
          data-testid="unsent-remove"
        >
          <Trash2 size={12} />
          {t("outbox.remove")}
        </button>
      </div>
    </li>
  );
}
