import { useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Bot, CornerDownLeft, User } from "../../../shared/ui/icons";
import type { AnnotationReply } from "./annotationFormat";

export interface AnnotationThreadProps {
  replies: readonly AnnotationReply[];
  /** 等 Agent 回复：最后一句是用户说的。 */
  awaiting: boolean;
  /** 不传时只读，不显示追问输入框。 */
  onFollowUp?: (text: string) => void;
}

function ReplyRow({ reply }: { reply: AnnotationReply }) {
  const { t } = useTranslation("editor");
  const agent = reply.role === "agent";
  const Icon = agent ? Bot : User;
  return (
    <li className="flex gap-2">
      <span
        className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
          agent ? "bg-brand-500 text-on-accent" : "bg-surface-active text-fg-secondary"
        }`}
      >
        <Icon size={12} aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-micro text-fg-subtle">
          {t(agent ? "annotations.thread.agent" : "annotations.thread.user")}
        </p>
        <p className="whitespace-pre-wrap break-words text-body leading-relaxed text-fg">
          {reply.text}
        </p>
      </div>
    </li>
  );
}

/** 标注弹层里开头备注之后的对话：Agent 回复与用户追问，底部可以继续追问。 */
export function AnnotationThread({ replies, awaiting, onFollowUp }: AnnotationThreadProps) {
  const { t } = useTranslation("editor");
  const [draft, setDraft] = useState("");
  const submit = () => {
    const text = draft.trim();
    if (!text || !onFollowUp) return;
    onFollowUp(text);
    setDraft("");
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };
  if (replies.length === 0 && !onFollowUp) return null;
  return (
    <div
      className="mt-2 flex flex-col gap-2 border-t border-line px-3 pt-2"
      data-testid="annotation-thread"
    >
      {replies.length > 0 && (
        <ol className="flex max-h-60 flex-col gap-2 overflow-y-auto">
          {replies.map((reply) => (
            <ReplyRow key={reply.id} reply={reply} />
          ))}
        </ol>
      )}
      {replies.length > 0 && awaiting && (
        <p className="text-micro text-brand-500">{t("annotations.thread.awaiting")}</p>
      )}
      {onFollowUp && replies.length > 0 && (
        <div className="flex items-center gap-1.5">
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder={t("annotations.thread.followUpPlaceholder")}
            aria-label={t("annotations.thread.followUp")}
            className="h-7 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 text-caption text-fg outline-none placeholder:text-fg-subtle focus:border-brand-500"
          />
          <button
            type="button"
            disabled={!draft.trim()}
            onClick={submit}
            title={t("annotations.thread.followUp")}
            aria-label={t("annotations.thread.followUp")}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-fg-subtle hover:bg-surface-hover hover:text-fg disabled:opacity-40"
          >
            <CornerDownLeft size={14} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
