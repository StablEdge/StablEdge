import { useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { AtSign, Send } from "../../shared/ui/icons";
import { ICON_BUTTON_CLASS } from "../../shared/ui/fieldControlStyles";
import {
  CONTEXT_MENU_PANEL_CLASS,
  contextMenuItemClass,
} from "../../shared/ui/overlay/ContextMenuShell";
import { DropdownShell } from "../../shared/ui/overlay/DropdownShell";
import { isComposingKey, isSubmitEnter } from "../chat/composer/composerKeys";
import { MENTION_PREFIX, TEAM_ICON_SIZE } from "./constants";
import { activeMentionQuery, insertMention } from "./mentions";
import { RoleAvatar } from "./RoleAvatar";
import { MemberStateBadge } from "./TeamBadges";
import type { MemberState, TeamRole } from "./types";

export interface MentionCandidate {
  role: TeamRole;
  state: MemberState;
  queued: number;
}

/** 群聊输入框：输入 `@` 弹出成员列表，选中的成员会收到这条消息进它的队列。 */
export function MentionComposer({
  candidates,
  draft,
  onDraftChange,
  onSend,
  relaying = false,
}: {
  candidates: MentionCandidate[];
  draft: string;
  onDraftChange: (text: string) => void;
  onSend: (text: string) => void;
  /** 负责人这一轮还在跑，发的话会转给他。 */
  relaying?: boolean;
}) {
  const { t } = useTranslation("pages");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState<number | null>(null);
  const [highlight, setHighlight] = useState(0);
  const query = caret === null ? null : activeMentionQuery(draft, caret);
  const options = query === null ? [] : candidates.filter((item) => item.role.name.includes(query));
  const open = options.length > 0;

  const syncCaret = () => setCaret(inputRef.current?.selectionStart ?? null);
  const placeCaret = (position: number) =>
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(position, position);
      setCaret(position);
    });

  const pick = (role: TeamRole) => {
    const next = insertMention(draft, caret ?? draft.length, role.name);
    onDraftChange(next.text);
    setHighlight(0);
    placeCaret(next.caret);
  };
  const startMention = () => {
    const at = caret ?? draft.length;
    onDraftChange(draft.slice(0, at) + MENTION_PREFIX + draft.slice(at));
    placeCaret(at + 1);
  };
  const send = () => {
    if (!draft.trim()) return;
    onSend(draft.trim());
    onDraftChange("");
    setCaret(null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isComposingKey(event)) return;
    if (open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setHighlight((current) => (current + step + options.length) % options.length);
      return;
    }
    if (open && (event.key === "Enter" || event.key === "Tab")) {
      event.preventDefault();
      pick(options[Math.min(highlight, options.length - 1)].role);
      return;
    }
    if (open && event.key === "Escape") {
      event.stopPropagation();
      setCaret(null);
      return;
    }
    if (isSubmitEnter(event)) {
      event.preventDefault();
      send();
    }
  };

  const box = (
    <>
      <textarea
        ref={inputRef}
        rows={2}
        value={draft}
        onChange={(event) => {
          onDraftChange(event.target.value);
          setCaret(event.target.selectionStart);
          setHighlight(0);
        }}
        onKeyDown={onKeyDown}
        onKeyUp={syncCaret}
        onClick={syncCaret}
        placeholder={t("agentTeam.chat.placeholder")}
        aria-label={t("agentTeam.chat.placeholder")}
        className="block w-full resize-none bg-transparent px-3 pt-2.5 text-body text-fg outline-none placeholder:text-fg-subtle"
      />
      <div className="flex items-center justify-between px-2 pb-2">
        <button
          type="button"
          onClick={startMention}
          aria-label={t("agentTeam.chat.mention")}
          title={t("agentTeam.chat.mention")}
          className={ICON_BUTTON_CLASS}
        >
          <AtSign size={TEAM_ICON_SIZE} />
        </button>
        <span className="text-micro text-fg-subtle">
          {t(relaying ? "agentTeam.chat.relayHint" : "agentTeam.chat.keyHint")}
        </span>
        <button
          type="button"
          onClick={send}
          disabled={!draft.trim()}
          aria-label={t("agentTeam.chat.send")}
          className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand-500 text-on-accent transition-colors hover:bg-brand-600 disabled:opacity-40"
        >
          <Send size={TEAM_ICON_SIZE} />
        </button>
      </div>
    </>
  );

  return (
    <div className="shrink-0 border-t border-line p-3">
      <DropdownShell
        open={open}
        onOpenChange={(next) => {
          if (!next) setCaret(null);
        }}
        placement="top-start"
        matchTriggerWidth
        className={CONTEXT_MENU_PANEL_CLASS}
        trigger={({ ref }) => (
          <div
            ref={ref}
            className="rounded-xl border border-line bg-surface-elevated transition-colors focus-within:border-brand-400"
          >
            {box}
          </div>
        )}
      >
        <p className="px-3 py-1.5 text-micro text-fg-subtle">{t("agentTeam.chat.mentionHint")}</p>
        {options.map((item, index) => (
          <button
            key={item.role.id}
            type="button"
            role="option"
            aria-selected={index === highlight}
            onMouseDown={(event) => {
              event.preventDefault();
              pick(item.role);
            }}
            onMouseEnter={() => setHighlight(index)}
            className={`${contextMenuItemClass()} ${index === highlight ? "bg-surface-hover" : ""}`}
          >
            <RoleAvatar roleId={item.role.id} name={item.role.name} size="xs" />
            <span className="flex-1 truncate text-body text-fg">{item.role.name}</span>
            {item.queued > 0 && (
              <span className="text-micro text-warning">
                {t("agentTeam.chat.queued", { count: item.queued })}
              </span>
            )}
            <MemberStateBadge state={item.state} />
          </button>
        ))}
      </DropdownShell>
    </div>
  );
}
