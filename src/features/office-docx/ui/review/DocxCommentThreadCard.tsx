import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { DocxComment } from "../../../../generated/commands";
import { ActionButton } from "../../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../../shared/ui/actionButtonConstants";
import { Collapse } from "../../../../shared/ui/Collapse";
import { ToneTag } from "../../../../shared/ui/ToneTag";
import { DOCX_MARKUP_RAIL_END_PX } from "../../constants";
import { DocxCommentActions, DocxCommentInput } from "./DocxCommentActions";
import { useDocxReviewConfig } from "./docxReviewContext";
import { formatCommentDate, type DocxCommentThread } from "./docxReviewModel";

const CARD_BASE_CLASS = "absolute cursor-default rounded-md border p-2 shadow-sm transition-colors";
const CARD_IDLE_CLASS = "border-line bg-surface-elevated";
const CARD_ACTIVE_CLASS = "border-brand-border bg-surface-elevated ring-1 ring-brand-border";
const CARD_RESOLVED_CLASS = "bg-surface-hover text-fg-muted";
const AUTHOR_DOT_CLASS = "inline-block size-2 shrink-0 rounded-full";
const COMMENT_TEXT_CLASS = "mt-1 whitespace-pre-wrap break-words";
const REPLY_CLASS = "mt-2 border-l border-line pl-2";

interface CommentHeaderProps {
  comment: DocxComment;
  /** 作者行末尾的状态标签。 */
  tag?: ReactNode;
  /** 第二行右侧的操作按钮。 */
  actions?: ReactNode;
}

/**
 * 两行：作者（占满、过长截断）+ 状态标签；日期 + 操作按钮。
 * 栏宽只有两百来 px，挤在一行时作者名被压到 0 宽、按钮溢出卡片。
 */
function CommentHeader({ comment, tag, actions }: CommentHeaderProps) {
  const review = useDocxReviewConfig();
  const { i18n } = useTranslation("editor");
  const date = formatCommentDate(comment.date, i18n.language);
  return (
    <>
      <div className="flex min-w-0 items-center gap-1.5">
        <span
          aria-hidden
          className={AUTHOR_DOT_CLASS}
          style={{ backgroundColor: review.colorOf(comment.author) }}
        />
        <span className="min-w-0 flex-1 truncate font-medium">
          {review.authorName(comment.author)}
        </span>
        {tag}
      </div>
      {date || actions ? (
        <div className="flex min-w-0 items-center gap-1">
          <span className="min-w-0 flex-1 truncate text-fg-subtle">{date}</span>
          {actions}
        </div>
      ) : null}
    </>
  );
}

/** 批注正文只作为纯文本渲染：不解析 HTML、不生成链接（URL 也只是文字）。 */
function CommentBody({ comment }: { comment: DocxComment }) {
  const text = comment.text ?? (comment.paragraphs ?? []).join("\n");
  return text ? <p className={COMMENT_TEXT_CLASS}>{text}</p> : null;
}

interface DocxCommentThreadCardProps {
  thread: DocxCommentThread;
  top: number;
  left: number;
  active: boolean;
  cardRef: (el: HTMLElement | null) => void;
}

/**
 * 一串批注气泡：顶层批注 + 按 parentId 归并的回复。已解决的整串灰显，默认折叠成标题。
 * 可编辑时标题第二行带回复 / 解决 / 删除（立即写入文件），回复框放在气泡底部。
 */
export function DocxCommentThreadCard({
  thread,
  top,
  left,
  active,
  cardRef,
}: DocxCommentThreadCardProps) {
  const { t } = useTranslation("editor");
  const review = useDocxReviewConfig();
  const [expanded, setExpanded] = useState(!thread.resolved);
  const [replying, setReplying] = useState(false);
  const editing = review.editing;
  const stateClass = active ? CARD_ACTIVE_CLASS : CARD_IDLE_CLASS;
  const toggle = thread.resolved ? (
    <ActionButton
      variant={ACTION_BUTTON_VARIANT.GHOST}
      aria-expanded={expanded}
      onClick={(event) => {
        event.stopPropagation();
        setExpanded((value) => !value);
      }}
    >
      {expanded ? t("office.docx.review.collapse") : t("office.docx.review.expand")}
    </ActionButton>
  ) : null;

  return (
    <article
      ref={cardRef}
      data-docx-comment-thread={thread.id}
      data-docx-comment-resolved={thread.resolved ? "" : undefined}
      data-docx-comment-active={active ? "" : undefined}
      aria-label={review.authorName(thread.root.author)}
      className={`${CARD_BASE_CLASS} ${stateClass} ${thread.resolved ? CARD_RESOLVED_CLASS : ""}`}
      style={{ top, left, right: DOCX_MARKUP_RAIL_END_PX }}
      onMouseEnter={() => review.hoverComment(thread.id)}
      onMouseLeave={() => review.hoverComment(null)}
      onClick={() => review.selectComment(thread.id)}
    >
      <CommentHeader
        comment={thread.root}
        tag={
          thread.resolved ? (
            <ToneTag tone="neutral">{t("office.docx.review.resolved")}</ToneTag>
          ) : null
        }
        actions={
          editing || toggle ? (
            <>
              {editing ? (
                <DocxCommentActions
                  thread={thread}
                  editing={editing}
                  onReply={() => setReplying(true)}
                />
              ) : null}
              {toggle}
            </>
          ) : null
        }
      />
      <Collapse open={expanded}>
        <CommentBody comment={thread.root} />
        {thread.replies.map((reply) => (
          <section
            key={reply.id}
            aria-label={t("office.docx.review.reply")}
            className={REPLY_CLASS}
          >
            <CommentHeader comment={reply} />
            <CommentBody comment={reply} />
          </section>
        ))}
      </Collapse>
      {editing && replying ? (
        <DocxCommentInput
          editing={editing}
          label={t("office.docx.review.replyPlaceholder")}
          submitLabel={t("office.docx.review.replyComment")}
          onSubmit={(text) =>
            editing.run({ kind: "reply", parentId: thread.id, text, author: editing.author })
          }
          onCancel={() => setReplying(false)}
        />
      ) : null}
    </article>
  );
}
