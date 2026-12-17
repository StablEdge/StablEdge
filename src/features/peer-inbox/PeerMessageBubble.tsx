/**
 * 跨对话来信在收件对话里的样子：和后台子代理结论送达同一种系统提示条（`shared/ui/NoticeStrip`），
 * 只换 icon 和颜色。一次投递的多封信各占一行：「来自 Agent」+ 可点的来源对话名 + 回复标记 +
 * 正文首行预览，默认收起，点开看全文。Agent 新建对话时的首信也走这里。
 * 发信方用 `delivery="steer"` 插进本轮的（`steered`）样式不变，只在首行标「插话」。
 *
 * 一次送达多封时收成一条手风琴（小屏上不把正文挤出去）：收起只有一行「N 封来信 · 来源… 最后一封摘要」，
 * 展开后逐封各占一行，每行仍可单独展开全文；「插话」只标在手风琴那一行。
 */
import { Bot, Reply } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { PeerMessageView } from "../../generated/commands";
import { ChatMarkdown } from "../../components/Chat/ChatMarkdown";
import { NOTICE_ICON_SIZE, NoticeRow, NoticeStrip } from "../../shared/ui/NoticeStrip";
import { ToneTag } from "../../shared/ui/ToneTag";
import { PIN_NAME_JOINER } from "../chat/system-turn/constants";
import { peerPreview } from "./peerMessages";
import { PeerThreadLink } from "./PeerThreadLink";

/** 与子代理条（info 蓝）、品牌色（同为蓝）区分开：整条来信用对话域的 peer 语义色。 */
const PEER_ICON_CLASS = "text-chat-peer";

function SteerTag() {
  const { t } = useTranslation("chat");
  return (
    <span data-testid="peer-steer-tag" className="inline-flex">
      <ToneTag tone="warning" title={t("peer.steerHint")}>
        {t("peer.steerTag")}
      </ToneTag>
    </span>
  );
}

function PeerMessageRow({ message, steered }: { message: PeerMessageView; steered: boolean }) {
  const { t } = useTranslation("chat");
  const reply = message.in_reply_to ? (
    <span
      data-testid="peer-reply-mark"
      title={message.in_reply_to}
      className="inline-flex items-center gap-1"
    >
      <Reply size={NOTICE_ICON_SIZE} />
      {t("peer.reply")}
    </span>
  ) : null;
  const steer = steered ? <SteerTag /> : null;
  return (
    <NoticeRow
      testId="peer-message-entry"
      icon={Bot}
      iconClassName={PEER_ICON_CLASS}
      tone="peer"
      label={<span data-testid="peer-badge">{t("peer.badge")}</span>}
      title={
        <PeerThreadLink threadId={message.from_thread_id} snapshotTitle={message.from_title} />
      }
      extra={
        reply || steer ? (
          <span className="inline-flex items-center gap-2">
            {reply}
            {steer}
          </span>
        ) : undefined
      }
      preview={peerPreview(message.body)}
      expandLabel={t("bubble.expand")}
      collapseLabel={t("bubble.collapse")}
      body={<ChatMarkdown content={message.body} />}
    />
  );
}

/** 来源对话按首次出现的顺序去重。 */
function uniqueSources(messages: PeerMessageView[]): PeerMessageView[] {
  const seen = new Set<string>();
  return messages.filter((message) => {
    if (seen.has(message.from_thread_id)) return false;
    seen.add(message.from_thread_id);
    return true;
  });
}

function PeerAccordion({ messages, steered }: { messages: PeerMessageView[]; steered: boolean }) {
  const { t } = useTranslation("chat");
  const last = messages[messages.length - 1];
  return (
    <NoticeRow
      testId="peer-accordion"
      icon={Bot}
      iconClassName={PEER_ICON_CLASS}
      tone="peer"
      label={
        <span data-testid="peer-accordion-count">
          {t("peer.accordion.label", { count: messages.length })}
        </span>
      }
      title={uniqueSources(messages).map((message, index) => (
        <span key={message.from_thread_id}>
          {index > 0 ? PIN_NAME_JOINER : null}
          <PeerThreadLink threadId={message.from_thread_id} snapshotTitle={message.from_title} />
        </span>
      ))}
      extra={steered ? <SteerTag /> : undefined}
      preview={peerPreview(last.body)}
      expandLabel={t("peer.accordion.expand", { count: messages.length })}
      collapseLabel={t("bubble.collapse")}
      bodyLayout="list"
      body={messages.map((message) => (
        <PeerMessageRow key={message.id} message={message} steered={false} />
      ))}
    />
  );
}

export function PeerMessageBubble({
  messages,
  segmentId,
  steered = false,
}: {
  messages: PeerMessageView[];
  segmentId?: string;
  /** 发信方插话插进了运行中的轮（轮中送达的来信段）。 */
  steered?: boolean;
}) {
  return (
    <NoticeStrip testId="peer-message-bubble" segmentId={segmentId}>
      {messages.length > 1 ? (
        <PeerAccordion messages={messages} steered={steered} />
      ) : (
        messages.map((message) => (
          <PeerMessageRow key={message.id} message={message} steered={steered} />
        ))
      )}
    </NoticeStrip>
  );
}
