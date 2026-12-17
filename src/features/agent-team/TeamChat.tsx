import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { CircleAlert, Gauge, Hash, RotateCcw } from "../../shared/ui/icons";
import { formatNumber, getLocale } from "../../i18n";
import { LEAD_SPEAKER, NOTICE_SPEAKER, TEAM_ICON_SIZE, TEAM_MICRO_ICON_SIZE } from "./constants";
import { MentionComposer, type MentionCandidate } from "./MentionComposer";
import type { MentionTarget } from "./mentions";
import { AvatarStack } from "./RoleAvatar";
import { TeamChatMessage } from "./TeamChatMessage";
import type { TeamMessage, TeamRole } from "./types";

/** 引用一段话：每行加 `> `，后面空一行接着写。 */
function quoteBlock(text: string): string {
  return `${text
    .trim()
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n")}\n\n`;
}

export function TeamChat({
  messages,
  lead,
  roleById,
  candidates,
  speakerName,
  draft,
  onDraftChange,
  onSend,
  threadId,
  relaying = false,
  error = null,
  onRetry,
}: {
  messages: TeamMessage[];
  lead: TeamRole | undefined;
  roleById: Map<string, TeamRole>;
  candidates: MentionCandidate[];
  speakerName: (speaker: string) => string;
  draft: string;
  onDraftChange: (text: string) => void;
  onSend: (text: string) => void;
  /** 真实办公室对话的 thread；示例对话没有。 */
  threadId?: string;
  /** 这一轮还在跑：发的话转给负责人，他收不下就排到这一轮结束后发。 */
  relaying?: boolean;
  error?: string | null;
  /** 这一轮出错时把用户这一轮的话重新发一次；没有可重发的话时不给。 */
  onRetry?: () => void;
}) {
  const { t } = useTranslation("pages");
  const quote = (text: string) => onDraftChange(`${quoteBlock(text)}${draft}`);
  const listRef = useRef<HTMLDivElement>(null);
  const targets = useMemo<MentionTarget[]>(
    () => [...roleById.values()].map((role) => ({ id: role.id, name: role.name })),
    [roleById],
  );
  const people = [
    ...(lead ? [{ roleId: lead.id, name: lead.name, lead: true }] : []),
    ...candidates.map((item) => ({ roleId: item.role.id, name: item.role.name })),
  ];
  const lastLength = messages.at(-1)?.text.length ?? 0;

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages.length, lastLength]);

  return (
    <aside className="flex w-full max-w-md shrink-0 flex-col border-l border-line bg-surface">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-3">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-500/10 text-brand-500">
          <Hash size={TEAM_ICON_SIZE} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-body font-semibold text-fg">{t("agentTeam.chat.title")}</p>
          <p className="text-micro text-fg-subtle">
            {t("agentTeam.chat.people", { count: people.length + 1 })}
          </p>
        </div>
        <AvatarStack people={people} max={4} />
      </header>

      <div ref={listRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {messages.length === 0 && (
          <p className="py-10 text-center text-caption text-fg-subtle">
            {t("agentTeam.chat.empty")}
          </p>
        )}
        {messages.map((message) =>
          message.budget ? (
            <p
              key={message.id}
              className="flex items-start gap-1.5 rounded-lg bg-warning-soft px-3 py-2 text-caption text-warning"
            >
              <Gauge size={TEAM_MICRO_ICON_SIZE} className="mt-0.5 shrink-0" />
              {t("agentTeam.chat.overBudget", {
                spent: formatNumber(message.budget.spent, getLocale(), { notation: "compact" }),
                limit: formatNumber(message.budget.limit, getLocale(), { notation: "compact" }),
              })}
            </p>
          ) : message.speaker === NOTICE_SPEAKER ? (
            <p key={message.id} className="flex items-center gap-2 text-micro text-fg-muted">
              <span className="flex-1 border-t border-dashed border-line" />
              <span className="shrink-0">{message.text}</span>
              <span className="flex-1 border-t border-dashed border-line" />
            </p>
          ) : (
            <TeamChatMessage
              key={message.id}
              message={message}
              name={speakerName(message.speaker)}
              roleId={message.speaker === LEAD_SPEAKER ? lead?.id : message.speaker}
              targets={targets}
              mentionedNames={(message.mentions ?? []).map(speakerName)}
              threadId={threadId}
              onQuote={quote}
            />
          ),
        )}
        {error && (
          <div className="flex items-start gap-1.5 rounded-lg bg-danger-soft px-3 py-2 text-caption text-danger">
            <CircleAlert size={TEAM_MICRO_ICON_SIZE} className="mt-0.5 shrink-0" />
            <span className="min-w-0 flex-1">{error}</span>
            {onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-danger/30 bg-surface px-2 py-0.5 text-micro transition-colors hover:bg-danger-soft"
              >
                <RotateCcw size={TEAM_MICRO_ICON_SIZE} />
                {t("agentTeam.chat.retry")}
              </button>
            )}
          </div>
        )}
      </div>

      <MentionComposer
        candidates={candidates}
        draft={draft}
        onDraftChange={onDraftChange}
        onSend={onSend}
        relaying={relaying}
      />
    </aside>
  );
}
