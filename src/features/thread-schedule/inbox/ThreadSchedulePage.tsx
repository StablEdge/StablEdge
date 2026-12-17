/**
 * 任务中心「对话定时」子页（设计稿 v3 方案 A，用户 11-23 批）：内容整体限宽居中（同待办页），
 * 分「定时列表」「运行记录」两个子页，运行记录的标签上带未读数。
 * 数据随 `useThreadScheduleInboxSync`（AppShell 常驻）保持更新；进页时再主动读一次。
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { X } from "../../../shared/ui/icons";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { InlineBadge } from "../../../shared/ui/InlineBadge";
import { PageSegmented } from "../../../shared/ui/PageHeader";
import { PAGE_CONTENT_WIDTH_CLASS } from "../../../shared/ui/pageHeaderStyles";
import { SCHEDULE_ACTION_ICON_SIZE, SCHEDULE_I18N_NS } from "./constants";
import { useScheduleInboxStore } from "./inboxStore";
import {
  PAGE_STACK_CLASS,
  SCHEDULE_VIEW,
  VIEW_TAB_LABEL_CLASS,
  type ScheduleView,
} from "./listLayout";
import { RunInboxSection } from "./RunInboxSection";
import { ScheduleListSection } from "./ScheduleListSection";

export function ThreadSchedulePage() {
  const { t } = useTranslation(SCHEDULE_I18N_NS);
  const [view, setView] = useState<ScheduleView>(SCHEDULE_VIEW.SCHEDULES);
  const lastError = useScheduleInboxStore((s) => s.lastError);
  const clearError = useScheduleInboxStore((s) => s.clearError);
  const unreadTotal = useScheduleInboxStore((s) => s.unreadTotal);

  useEffect(() => {
    void useScheduleInboxStore.getState().refresh();
  }, []);

  const tabs = (
    <PageSegmented
      items={[
        { id: SCHEDULE_VIEW.SCHEDULES, label: t("threadSchedule.view.schedules") },
        {
          id: SCHEDULE_VIEW.RUNS,
          label: (
            <span className={VIEW_TAB_LABEL_CLASS}>
              {t("threadSchedule.runs.title")}
              <InlineBadge
                count={unreadTotal}
                label={t("threadSchedule.runs.unreadCount", { count: unreadTotal })}
              />
            </span>
          ),
        },
      ]}
      value={view}
      onChange={setView}
    />
  );

  return (
    <div className={`${PAGE_STACK_CLASS} ${PAGE_CONTENT_WIDTH_CLASS}`}>
      {lastError ? (
        <InlineAlert
          tone="danger"
          role="alert"
          actions={
            <button
              type="button"
              onClick={clearError}
              aria-label={t("action.close")}
              title={t("action.close")}
              className="p-0.5"
            >
              <X size={SCHEDULE_ACTION_ICON_SIZE} />
            </button>
          }
        >
          <span className="break-all">{lastError}</span>
        </InlineAlert>
      ) : null}
      {view === SCHEDULE_VIEW.SCHEDULES ? (
        <ScheduleListSection tabs={tabs} />
      ) : (
        <RunInboxSection tabs={tabs} />
      )}
    </div>
  );
}
