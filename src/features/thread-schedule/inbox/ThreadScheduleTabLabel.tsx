/** 任务中心子页切换里「对话定时」的标签：文字后跟未读数。 */
import { useTranslation } from "react-i18next";
import { InlineBadge } from "../../../shared/ui/InlineBadge";
import { SCHEDULE_I18N_NS } from "./constants";
import { useScheduleInboxStore } from "./inboxStore";

export function ThreadScheduleTabLabel() {
  const { t } = useTranslation(SCHEDULE_I18N_NS);
  const count = useScheduleInboxStore((s) => s.unreadTotal);
  return (
    <span className="inline-flex items-center gap-1.5">
      {t("threadSchedule.tab.schedules")}
      <InlineBadge count={count} label={t("threadSchedule.runs.unreadCount", { count })} />
    </span>
  );
}
