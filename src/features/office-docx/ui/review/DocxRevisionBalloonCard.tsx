import { useState } from "react";
import { useTranslation } from "react-i18next";

import type { DocxRunRevisionKind } from "../../../../generated/commands";
import { ActionButton } from "../../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../../shared/ui/actionButtonConstants";
import {
  DOCX_BALLOON_COLLAPSE_CHARS,
  DOCX_BALLOON_COLLAPSE_LINES,
  DOCX_MARKUP_RAIL_END_PX,
} from "../../constants";
import { useDocxReviewConfig } from "./docxReviewContext";
import { DOCX_BALLOON_KIND, type DocxRevisionBalloon } from "./docxRevisionBalloons";

/** 与批注气泡同一套卡片外观（DocxCommentThreadCard）；修订气泡不能选中，只有常态。 */
const CARD_CLASS =
  "absolute cursor-default rounded-md border border-line bg-surface-elevated p-2 shadow-sm";
const CARD_CLICKABLE_CLASS = "cursor-pointer hover:bg-surface-hover";
const AUTHOR_DOT_CLASS = "inline-block size-2 shrink-0 rounded-full";
const TEXT_CLASS = "mt-1 whitespace-pre-wrap break-words text-fg-secondary";
/** 被删的原文整段整段删掉的可能很长：先收成六行，点「展开」看全文（与 DOCX_BALLOON_COLLAPSE_LINES 一致）。 */
const TEXT_COLLAPSED_CLASS = `${TEXT_CLASS} line-clamp-6`;

/** 原文够长才给展开按钮：按字数和换行数估，不量 DOM（估高了只是按钮点了没变化）。 */
function isLongText(text: string): boolean {
  if (text.length > DOCX_BALLOON_COLLAPSE_CHARS) return true;
  return text.split("\n").length > DOCX_BALLOON_COLLAPSE_LINES;
}

/** 几个属性名连成一句。用 conjunction：unit 在中文里没有分隔符（「加粗倾斜」）、英文里只有空格。 */
function joinList(items: string[], locale: string): string {
  if (typeof Intl.ListFormat !== "function") return items.join(", ");
  return new Intl.ListFormat(locale, { style: "narrow", type: "conjunction" }).format(items);
}

interface DocxRevisionBalloonCardProps {
  balloon: DocxRevisionBalloon;
  top: number;
  left: number;
  cardRef: (el: HTMLElement | null) => void;
}

/**
 * 一个修订气泡：标题（修订种类 + 作者，作者色圆点）+ 被删的原文 / 改了哪些格式。
 * 被删文字的气泡带 data-docx-revision-id：可编辑时点它弹接受 / 拒绝（DocxRevisionClickLayer 的事件委托），
 * 「上一处 / 下一处修订」也滚到它。原文只作为纯文本渲染。
 */
export function DocxRevisionBalloonCard({
  balloon,
  top,
  left,
  cardRef,
}: DocxRevisionBalloonCardProps) {
  const { t, i18n } = useTranslation("editor");
  const review = useDocxReviewConfig();
  const format = balloon.kind === DOCX_BALLOON_KIND.FORMAT;
  const revision = {
    kind: balloon.kind as DocxRunRevisionKind,
    id: balloon.revisionId ?? "",
    author: balloon.author,
  };
  const title = format
    ? t("office.docx.review.formatChange", { author: review.authorName(balloon.author) })
    : balloon.text
      ? review.describeRevision(revision)
      : review.describeParagraphMark(revision);
  const body = format
    ? joinList(
        balloon.properties.map((key) => t(key)),
        i18n.language,
      )
    : balloon.text;
  const clickable = !format && balloon.revisionId !== null;
  const [expanded, setExpanded] = useState(false);
  const collapsible = !format && isLongText(balloon.text);

  return (
    <article
      ref={cardRef}
      data-docx-revision-balloon={balloon.id}
      data-docx-revision={clickable ? balloon.kind : undefined}
      data-docx-revision-id={clickable ? (balloon.revisionId ?? undefined) : undefined}
      data-docx-revision-paragraph={clickable ? (balloon.paragraphId ?? undefined) : undefined}
      className={clickable && review.editing ? `${CARD_CLASS} ${CARD_CLICKABLE_CLASS}` : CARD_CLASS}
      style={{ top, left, right: DOCX_MARKUP_RAIL_END_PX }}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <span
          aria-hidden
          className={AUTHOR_DOT_CLASS}
          style={{ backgroundColor: review.colorOf(balloon.author) }}
        />
        <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
        {collapsible ? (
          <ActionButton
            variant={ACTION_BUTTON_VARIANT.GHOST}
            aria-expanded={expanded}
            onClick={(event) => {
              // 不触发卡片上的接受 / 拒绝弹层。
              event.stopPropagation();
              setExpanded((value) => !value);
            }}
          >
            {expanded ? t("office.docx.review.collapse") : t("office.docx.review.expand")}
          </ActionButton>
        ) : null}
      </div>
      {body ? (
        <p className={collapsible && !expanded ? TEXT_COLLAPSED_CLASS : TEXT_CLASS}>{body}</p>
      ) : null}
    </article>
  );
}
