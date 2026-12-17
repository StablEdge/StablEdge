import { useTranslation } from "react-i18next";
import { UnreadBadge } from "../../../../shared/ui/UnreadBadge";
import { UNREAD_BADGE_TONE } from "../../../../shared/ui/unreadBadgeConstants";
import { SIDEBAR_PENDING_SLOT_CLASS } from "../constants";
import { QUESTION_PENDING_BUTTON_CLASS, QUESTION_PENDING_MUTED_CLASS } from "./constants";
import { openQuestionPanel } from "./questionNavigation";
import { useMasterPendingCount } from "./useMasterPendingCount";

/**
 * 待答数（只画数字）。没有待答时不画。
 * - 默认：黄色角标（入口图标上）。待答问题是「等你处理」，和待办同一档（设计稿 11-12 ⑱）。
 * - `muted`：跟在标题后的灰字（从对话菜单行，⑲），不带底。
 */
export function QuestionPendingCount({ count, muted = false }: { count: number; muted?: boolean }) {
  const { t } = useTranslation("chat");
  if (muted) {
    if (count <= 0) return null;
    return (
      <span
        className={QUESTION_PENDING_MUTED_CLASS}
        title={t("masterSlave.question.pending.badgeTitle", { count })}
        data-testid="question-pending-count"
      >
        {count}
      </span>
    );
  }
  return (
    <UnreadBadge
      count={count}
      tone={UNREAD_BADGE_TONE.WARNING}
      title={t("masterSlave.question.pending.badgeTitle", { count })}
      testId="question-pending-count"
    />
  );
}

/** 胶囊与左栏的待答数：点击切到主对话并打开问题表。没有待答时只占位保证对齐。 */
export function QuestionPendingButton({ masterId }: { masterId: string }) {
  const count = useMasterPendingCount(masterId);
  return <PendingButton masterId={masterId} count={count} />;
}

/**
 * 待答数按钮：点击切到该对话并打开它名下的待确定；没有待答时只占位保证对齐。
 * 按钮本身不画底，外形全交给 `UnreadBadge`；左栏里它在行尾槽位（行的高亮框里面），
 * 悬停时 ⋯ 出现在它左边，它自己不挪位置。
 */
export function PendingButton({ masterId, count }: { masterId: string; count: number }) {
  const { t } = useTranslation("chat");
  if (count <= 0) return <span className={SIDEBAR_PENDING_SLOT_CLASS} aria-hidden="true" />;
  const label = t("masterSlave.question.pending.badgeTitle", { count });
  return (
    <button
      type="button"
      className={QUESTION_PENDING_BUTTON_CLASS}
      title={label}
      aria-label={label}
      data-testid="question-pending-button"
      onClick={(event) => {
        event.stopPropagation();
        openQuestionPanel(masterId);
      }}
    >
      <UnreadBadge count={count} tone={UNREAD_BADGE_TONE.WARNING} />
    </button>
  );
}
