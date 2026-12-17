/**
 * 任务详情左侧的正文（详情稿 v13）：一张卡片分三段——描述、验收标准、关联，段与段之间一条分割线；
 * 卡片外的说明段（交付说明、打回原因）用 {@link DetailNote}。
 * 同事转发 / 派任务接进来的描述只在显示时整理（`tidyShareDescription`）。同事派来的任务在「关联」里
 * 总有一条「来源 · 在消息中打开」，回到那条派任务会话。执行对话平时从底部步骤条右侧打开；步骤条不
 * 显示时（任务已结束）在「关联」里补一条「对话 · 对话名」。
 */
import { useTranslation } from "react-i18next";
import type { IssueDetail } from "../../../generated/commands";
import { formatDateTime, getLocale } from "../../../i18n";
import { toColleagueConversationId } from "../../messages/panel-focus/conversationId";
import { openMessagePanelAt } from "../../messages/panel-focus/messagePanelFocusStore";
import { PeerThreadLink } from "../../peer-inbox/PeerThreadLink";
import { colleagueInfoOf, isAssignedToMe } from "../colleague/kindGuards";
import { tidyShareDescription } from "../colleague/shareDescription";
import { messageConversationIdOf } from "../colleague/shareLink";
import { ISSUE_I18N_NS } from "../constants";
import { IssueLinkItem } from "../IssueLinkItem";
import { showsProgress } from "../progress/progressLogic";
import {
  DETAIL_BODY_TEXT_CLASS,
  DETAIL_CARD_CLASS,
  DETAIL_CARD_SECTION_CLASS,
  DETAIL_NOTE_CLASS,
  DETAIL_NOTE_TIME_CLASS,
  DETAIL_SECTION_TITLE_CLASS,
  DETAIL_TEST_ID,
  DETAIL_TEXT_BUTTON_CLASS,
} from "./detailConstants";

export function DetailContentCard({ detail }: { detail: IssueDetail }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const { issue, links } = detail;
  const description = tidyShareDescription(issue.description, {
    title: issue.title,
    acceptance: issue.acceptance,
    dueAt: issue.dueAt,
    linkValues: links.map((link) => link.value),
  });
  const info = colleagueInfoOf(issue);
  // 关联里已经有指向那条会话的链接时不重复给。
  const sourceShare =
    info && isAssignedToMe(issue) && !links.some((link) => messageConversationIdOf(link.value))
      ? info.shareUuid
      : null;
  const threadId = issue.assigneeThreadId;
  // 关联里已经有这个对话时不重复给。
  const execThread =
    threadId && !showsProgress(issue) && !links.some((link) => link.value === threadId)
      ? threadId
      : null;
  const hasLinks = links.length > 0 || sourceShare !== null || execThread !== null;
  if (!description && !issue.acceptance && !hasLinks) return null;

  return (
    <div className={DETAIL_CARD_CLASS} data-testid={DETAIL_TEST_ID.card}>
      {description && (
        <section className={DETAIL_CARD_SECTION_CLASS} data-testid="issue-detail-description">
          <h4 className={DETAIL_SECTION_TITLE_CLASS}>{t("issues.field.description")}</h4>
          <p className={DETAIL_BODY_TEXT_CLASS}>{description}</p>
        </section>
      )}
      {issue.acceptance && (
        <section className={DETAIL_CARD_SECTION_CLASS}>
          <h4 className={DETAIL_SECTION_TITLE_CLASS}>{t("issues.field.acceptance")}</h4>
          <p className={DETAIL_BODY_TEXT_CLASS}>{issue.acceptance}</p>
        </section>
      )}
      {hasLinks && (
        <section className={DETAIL_CARD_SECTION_CLASS}>
          <h4 className={DETAIL_SECTION_TITLE_CLASS}>{t("issues.detail.links")}</h4>
          <ul className="space-y-1 text-caption text-fg-secondary">
            {sourceShare !== null && (
              <li className="flex min-w-0 items-center gap-1">
                <span className="shrink-0">{t("issues.link.external")} ·</span>
                <button
                  type="button"
                  className={`${DETAIL_TEXT_BUTTON_CLASS} text-info`}
                  onClick={() =>
                    openMessagePanelAt({ conversationId: toColleagueConversationId(sourceShare) })
                  }
                >
                  {t("issues.link.openInMessages")}
                </button>
              </li>
            )}
            {links.map((link) => (
              <IssueLinkItem key={`${link.kind}:${link.value}`} link={link} />
            ))}
            {execThread !== null && (
              <li
                className="flex min-w-0 items-center gap-1"
                data-testid={DETAIL_TEST_ID.execThread}
              >
                <span className="shrink-0">{t("issues.link.thread")} ·</span>
                <PeerThreadLink threadId={execThread} />
              </li>
            )}
          </ul>
        </section>
      )}
    </div>
  );
}

export interface DetailNoteProps {
  title: string;
  text: string;
  /** 写下的时间（毫秒）；不知道时不显示。 */
  at?: number | null;
  testId: string;
}

/** 卡片外的一段说明：小标题（可带时间）+ 正文。 */
export function DetailNote({ title, text, at = null, testId }: DetailNoteProps) {
  const locale = getLocale();
  return (
    <section className={DETAIL_NOTE_CLASS} data-testid={testId}>
      <h4 className={DETAIL_SECTION_TITLE_CLASS}>
        <span>{title}</span>
        {at !== null && (
          <time className={DETAIL_NOTE_TIME_CLASS}>{formatDateTime(at, locale)}</time>
        )}
      </h4>
      <p className={DETAIL_BODY_TEXT_CLASS}>{text}</p>
    </section>
  );
}
