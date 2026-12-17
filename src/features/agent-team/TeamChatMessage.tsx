import { useTranslation } from "react-i18next";
import { Check, CircleAlert, CornerDownRight, ListPlus, Undo2 } from "../../shared/ui/icons";
import { AssistantTurnBody } from "../../components/Chat/AssistantTurnBody";
import { FileOutputGroup } from "../../components/Chat/FileOutputGroup";
import { MessageActions } from "../../components/Chat/MessageActions";
import { AssistantOutputBlock } from "../../components/Chat/MessageRenderBlocks";
import { LEAD_SPEAKER, TEAM_MICRO_ICON_SIZE, USER_SPEAKER } from "./constants";
import { DeliveredFiles, MemberProcess } from "./MemberProcess";
import { splitMentions, type MentionTarget } from "./mentions";
import { OfficeChatCard } from "./OfficeChatCard";
import { RoleAvatar } from "./RoleAvatar";
import type { TeamMessage } from "./types";

const BUBBLE_BASE_CLASS = "inline-block max-w-full rounded-xl border px-3 py-2 text-body text-fg";
const BUBBLE_CLASS = `${BUBBLE_BASE_CLASS} border-line bg-surface-elevated`;
const ASKS_LEAD_BUBBLE_CLASS = `${BUBBLE_BASE_CLASS} border-warning/30 bg-warning-soft`;
const ACCEPTED_BUBBLE_CLASS = `${BUBBLE_BASE_CLASS} border-success/30 bg-success-soft`;
const REJECTED_BUBBLE_CLASS = `${BUBBLE_BASE_CLASS} border-danger/30 bg-danger-soft`;
const CONSULT_ASK_CLASS = `${BUBBLE_BASE_CLASS} border-dashed border-info-border bg-info-soft`;
const CONSULT_REPLY_CLASS = `${BUBBLE_BASE_CLASS} border-info-border bg-info-soft`;
/** 负责人的发言里有工具块，铺满一行。 */
const BODY_BUBBLE_CLASS =
  "rounded-xl border border-line bg-surface-elevated px-3 py-2 text-body text-fg";

export function TeamChatMessage({
  message,
  name,
  roleId,
  targets,
  mentionedNames,
  threadId,
  onQuote,
}: {
  message: TeamMessage;
  name: string;
  roleId: string | undefined;
  targets: MentionTarget[];
  mentionedNames: string[];
  threadId?: string;
  /** 把这段话引用进输入框。 */
  onQuote?: (text: string) => void;
}) {
  const { t } = useTranslation("pages");
  const mine = message.speaker === USER_SPEAKER;
  const isLead = message.speaker === LEAD_SPEAKER;
  const body = splitMentions(message.text, targets).map((segment, index) =>
    segment.roleId ? (
      <span
        key={index}
        className={`rounded px-0.5 font-medium ${mine ? "underline" : "bg-brand-500/10 text-brand-500"}`}
      >
        {segment.text}
      </span>
    ) : (
      <span key={index}>{segment.text}</span>
    ),
  );
  const NoteIcon = message.direct ? CornerDownRight : ListPlus;
  const mentionNote = mentionedNames.length > 0 && (
    <p
      className={`mt-1 flex items-center gap-1 text-micro text-fg-subtle ${mine ? "justify-end" : ""}`}
    >
      <NoteIcon size={TEAM_MICRO_ICON_SIZE} />
      {t(message.direct ? "agentTeam.chat.directTo" : "agentTeam.chat.addedToQueue", {
        names: mentionedNames.join(", "),
      })}
    </p>
  );

  if (mine) {
    return (
      <div className="flex flex-col items-end">
        <p className="mb-1 text-micro text-fg-subtle">{message.time}</p>
        <div className="max-w-xs whitespace-pre-wrap rounded-xl bg-user-message px-3 py-2 text-body text-fg">
          {body}
        </div>
        {message.relay ? (
          <p className="mt-1 text-micro text-fg-subtle">
            {t(
              message.relay === "relayed" ? "agentTeam.chat.relayed" : "agentTeam.chat.relayQueued",
            )}
          </p>
        ) : (
          mentionNote
        )}
      </div>
    );
  }

  const bubbleClass = message.asksLead ? ASKS_LEAD_BUBBLE_CLASS : BUBBLE_CLASS;
  let content = <div className={`${bubbleClass} whitespace-pre-wrap`}>{body}</div>;
  if (message.verdict) {
    const { accepted, title, reason } = message.verdict;
    const VerdictIcon = accepted ? Check : Undo2;
    content = (
      <div className={accepted ? ACCEPTED_BUBBLE_CLASS : REJECTED_BUBBLE_CLASS}>
        <VerdictIcon size={TEAM_MICRO_ICON_SIZE} className="mr-1 inline align-middle" />
        {accepted
          ? t("agentTeam.chat.accepted", { title })
          : t("agentTeam.chat.rejected", { title, reason })}
      </div>
    );
  } else if (message.consult) {
    const asking = message.consult.kind === "ask";
    content = (
      <div className={`${asking ? CONSULT_ASK_CLASS : CONSULT_REPLY_CLASS} whitespace-pre-wrap`}>
        <p className="mb-0.5 text-micro text-info">
          {t(asking ? "agentTeam.chat.consultAsk" : "agentTeam.chat.consultReply")}
        </p>
        {body}
      </div>
    );
  } else if (message.card && threadId) {
    content = <OfficeChatCard part={message.card} threadId={threadId} />;
  } else if (message.body) {
    content = (
      <div className={BODY_BUBBLE_CLASS}>
        <AssistantTurnBody turn={message.body} isStreaming={message.streaming} />
      </div>
    );
  } else if (message.markdown && message.text) {
    content = (
      <div className={bubbleClass}>
        <AssistantOutputBlock content={message.text} streaming={message.streaming} />
      </div>
    );
  }

  const copyable = Boolean(message.text) && !message.streaming && !message.verdict;
  const peerName = message.consult
    ? (targets.find((target) => target.id === message.consult?.peer)?.name ?? message.consult.peer)
    : "";
  const consultState = message.consult?.state;

  return (
    <div className="group/bubble flex gap-2.5">
      <RoleAvatar roleId={roleId ?? message.speaker} name={name} size="sm" lead={isLead} />
      <div className="min-w-0 flex-1">
        <p className="mb-1 flex items-center gap-1.5 text-micro">
          <span className="font-medium text-fg-secondary">{name}</span>
          {isLead && (
            <span className="rounded bg-brand-soft px-1 text-brand">{t("agentTeam.org.lead")}</span>
          )}
          {message.asksLead && (
            <span className="rounded border border-warning px-1 text-warning">
              {t("agentTeam.chat.asksLead")}
            </span>
          )}
          {message.ticked !== undefined && (
            <span
              className={`rounded px-1 ${message.ticked ? "bg-success-soft text-success" : "bg-warning-soft text-warning"}`}
            >
              {t(message.ticked ? "agentTeam.chat.ticked" : "agentTeam.chat.notTicked")}
            </span>
          )}
          {message.steer && (
            <span className="rounded bg-brand-500/10 px-1 text-brand-500">
              {t("agentTeam.chat.steer")}
            </span>
          )}
          {message.consult?.kind === "reply" && (
            <span className="text-fg-muted">{t("agentTeam.chat.replyTo", { name: peerName })}</span>
          )}
          <span className="text-fg-subtle">{message.time}</span>
        </p>
        {(message.text || message.card || message.verdict || message.body) && content}
        {consultState && (
          <p className="mt-1 text-micro text-fg-subtle">
            {t(
              consultState === "waiting"
                ? "agentTeam.chat.consultWaiting"
                : "agentTeam.chat.consultMissed",
              { name: peerName },
            )}
          </p>
        )}
        {message.outputs && (
          <FileOutputGroup files={message.outputs} threadId={threadId} turnId={message.id} />
        )}
        {message.files && <DeliveredFiles files={message.files} />}
        {message.failed && (
          <p className="mt-1 flex items-center gap-1 text-micro text-danger">
            <CircleAlert size={TEAM_MICRO_ICON_SIZE} />
            {t("agentTeam.chat.memberFailed")}
          </p>
        )}
        {message.process && <MemberProcess {...message.process} />}
        {mentionNote}
        {copyable && (
          <div className="mt-1">
            <MessageActions text={message.text} onQuote={onQuote} />
          </div>
        )}
      </div>
    </div>
  );
}
