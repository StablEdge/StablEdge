import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { formatCommentDate } from "../../../../../features/office-docx/ui/review/docxReviewModel";
import { ActionButton } from "../../../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../../../shared/ui/actionButtonConstants";
import { Collapse } from "../../../../../shared/ui/Collapse";
import { ToneTag } from "../../../../../shared/ui/ToneTag";
import { PptxCommentActions } from "./PptxCommentActions";
import { PptxCommentInput } from "./PptxCommentInput";
import { PPTX_COMMENT_DATA_ATTR } from "./pptxCommentConstants";
import { usePptxComments } from "./pptxCommentsHook";
import type { PptxCommentEntry, PptxCommentThread } from "./pptxCommentTypes";

const CARD_BASE_CLASS =
  "cursor-default rounded-md border p-2 text-caption shadow-sm transition-colors";
const CARD_IDLE_CLASS = "border-line bg-surface-elevated";
const CARD_ACTIVE_CLASS = "border-brand-border bg-surface-elevated ring-1 ring-brand-border";
const CARD_RESOLVED_CLASS = "bg-surface-hover text-fg-muted";
const AUTHOR_DOT_CLASS = "inline-block size-2 shrink-0 rounded-full";
const COMMENT_TEXT_CLASS = "mt-1 whitespace-pre-wrap break-words";
const REPLY_CLASS = "mt-2 border-l border-line pl-2";

interface EntryViewProps {
  entry: PptxCommentEntry;
  slideIndex: number;
  resolved?: boolean;
  tag?: ReactNode;
  extra?: ReactNode;
  onReply?: () => void;
}

/** 一条批注或回复：作者行 + 日期 / 操作行 + 正文（纯文本，不解析 HTML、不生成链接）；编辑时正文换成输入框。 */
function EntryView({ entry, slideIndex, resolved, tag, extra, onReply }: EntryViewProps) {
  const { t, i18n } = useTranslation("editor");
  const ctx = usePptxComments();
  const [editingText, setEditingText] = useState(false);
  const editing = ctx?.editing ?? null;
  const date = formatCommentDate(entry.date, i18n.language);
  const author = entry.author || t("office.pptx.comments.unknownAuthor");
  return (
    <>
      <div className="flex min-w-0 items-center gap-1.5">
        <span
          aria-hidden
          className={AUTHOR_DOT_CLASS}
          style={{ backgroundColor: ctx?.colorOf(entry.author) }}
        />
        <span className="min-w-0 flex-1 truncate font-medium">{author}</span>
        {tag}
      </div>
      <div className="flex min-w-0 items-center gap-1">
        <span className="min-w-0 flex-1 truncate text-fg-subtle">{date}</span>
        {editing && !editingText ? (
          <PptxCommentActions
            entry={entry}
            slideIndex={slideIndex}
            resolved={resolved}
            editing={editing}
            onReply={onReply}
            onEdit={() => setEditingText(true)}
          />
        ) : null}
        {extra}
      </div>
      {editing && editingText ? (
        <PptxCommentInput
          busy={editing.busy}
          label={t("office.pptx.comments.editPlaceholder")}
          submitLabel={t("office.pptx.comments.saveEdit")}
          initialText={entry.text}
          onSubmit={(text) => editing.run({ kind: "edit", slideIndex, commentId: entry.id, text })}
          onCancel={() => setEditingText(false)}
        />
      ) : entry.text ? (
        <p className={COMMENT_TEXT_CLASS}>{entry.text}</p>
      ) : null}
    </>
  );
}

interface PptxCommentCardProps {
  thread: PptxCommentThread;
  /** 「全部页」模式下在卡片顶上标页码。 */
  showSlide: boolean;
}

/** 一串批注：根批注 + 回复；已解决的整串灰显并默认折叠。 */
export function PptxCommentCard({ thread, showSlide }: PptxCommentCardProps) {
  const { t } = useTranslation("editor");
  const ctx = usePptxComments();
  const [expanded, setExpanded] = useState(!thread.resolved);
  const [replying, setReplying] = useState(false);
  const active = ctx?.activeId === thread.id;
  const editing = ctx?.editing ?? null;
  const toggle = thread.resolved ? (
    <ActionButton
      variant={ACTION_BUTTON_VARIANT.GHOST}
      aria-expanded={expanded}
      onClick={(event) => {
        event.stopPropagation();
        setExpanded((value) => !value);
      }}
    >
      {expanded ? t("office.pptx.comments.collapse") : t("office.pptx.comments.expand")}
    </ActionButton>
  ) : null;

  return (
    <article
      {...{ [PPTX_COMMENT_DATA_ATTR.THREAD]: thread.id }}
      aria-label={thread.root.author || t("office.pptx.comments.unknownAuthor")}
      aria-current={active || undefined}
      className={`${CARD_BASE_CLASS} ${active ? CARD_ACTIVE_CLASS : CARD_IDLE_CLASS} ${
        thread.resolved ? CARD_RESOLVED_CLASS : ""
      }`}
      onMouseEnter={() => ctx?.setHoverId(thread.id)}
      onMouseLeave={() => ctx?.setHoverId(null)}
      onClick={() => ctx?.selectThread(thread)}
    >
      {showSlide ? (
        <div className="mb-1 text-fg-subtle">
          {t("office.pptx.slideLabel", { index: thread.slideIndex + 1 })}
        </div>
      ) : null}
      <EntryView
        entry={thread.root}
        slideIndex={thread.slideIndex}
        resolved={thread.resolved}
        tag={
          thread.resolved ? (
            <ToneTag tone="neutral">{t("office.pptx.comments.resolved")}</ToneTag>
          ) : null
        }
        extra={toggle}
        onReply={() => setReplying(true)}
      />
      <Collapse open={expanded}>
        {thread.replies.map((reply) => (
          <section
            key={reply.id}
            aria-label={t("office.pptx.comments.reply")}
            className={REPLY_CLASS}
          >
            <EntryView entry={reply} slideIndex={thread.slideIndex} />
          </section>
        ))}
      </Collapse>
      {editing && replying ? (
        <PptxCommentInput
          busy={editing.busy}
          label={t("office.pptx.comments.replyPlaceholder")}
          submitLabel={t("office.pptx.comments.reply")}
          onSubmit={(text) =>
            editing.run({
              kind: "reply",
              slideIndex: thread.slideIndex,
              parentId: thread.id,
              text,
              author: editing.author,
            })
          }
          onCancel={() => setReplying(false)}
        />
      ) : null}
    </article>
  );
}
