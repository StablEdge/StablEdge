/**
 * 「定时列表」子页（设计稿 v3，同待办页的表格）：工具条（子页切换 + 搜索 / 筛选 + 件数）、表头、
 * 按状态分的组（生效中 / 已暂停 / 已取消，已取消默认收起）。行内可暂停 / 恢复、取消、删除。
 */
import { CalendarClock } from "../../../shared/ui/icons";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { DataListCell, DataListHeader } from "../../../shared/ui/dataList";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { SCHEDULE_EMPTY_ICON_SIZE, SCHEDULE_I18N_NS } from "./constants";
import { useScheduleInboxStore } from "./inboxStore";
import {
  SCHEDULE_COLUMN,
  SCHEDULE_GROUPS_COLLAPSED,
  SCHEDULE_GROUPS_WITH_HINT,
  TOOLBAR_CLASS,
} from "./listLayout";
import { ListGroupSection } from "./ListGroupSection";
import { openScheduleThread } from "./runActions";
import { ScheduleFilterBar } from "./ScheduleFilterBar";
import { filterSchedules, groupSchedules, scheduleThreadIds } from "./scheduleFilters";
import { ScheduleRow } from "./ScheduleRow";
import { useThreadTitles } from "./threadTitles";

export function ScheduleListSection({ tabs }: { tabs: ReactNode }) {
  const { t } = useTranslation(SCHEDULE_I18N_NS);
  const { schedules, loaded, filter, setFilter, setPaused, cancel, remove } = useScheduleInboxStore(
    useShallow((s) => ({
      schedules: s.schedules,
      loaded: s.schedulesLoaded,
      filter: s.filter,
      setFilter: s.setFilter,
      setPaused: s.setPaused,
      cancel: s.cancel,
      remove: s.remove,
    })),
  );
  const threadIds = scheduleThreadIds(schedules);
  const titles = useThreadTitles(threadIds);
  const titleOf = (threadId: string) => titles[threadIds.indexOf(threadId)] ?? "";
  const visible = filterSchedules(schedules, filter, titleOf);
  const groups = groupSchedules(visible);

  return (
    <>
      <div className={TOOLBAR_CLASS}>
        {tabs}
        <ScheduleFilterBar
          filter={filter}
          onChange={setFilter}
          threadIds={threadIds}
          threadTitleOf={titleOf}
          matched={visible.length}
        />
      </div>
      {loaded && visible.length === 0 ? (
        <EmptyState
          icon={<CalendarClock size={SCHEDULE_EMPTY_ICON_SIZE} strokeWidth={1.2} />}
          title={t(
            schedules.length === 0 ? "threadSchedule.list.empty" : "threadSchedule.list.noMatch",
          )}
          description={schedules.length === 0 ? t("threadSchedule.list.emptyHint") : undefined}
        />
      ) : null}
      {groups.length > 0 ? (
        <DataListHeader aria-hidden>
          <DataListCell {...SCHEDULE_COLUMN.status} />
          <DataListCell {...SCHEDULE_COLUMN.title}>{t("threadSchedule.column.title")}</DataListCell>
          <DataListCell {...SCHEDULE_COLUMN.target}>
            {t("threadSchedule.column.target")}
          </DataListCell>
          <DataListCell {...SCHEDULE_COLUMN.next}>{t("threadSchedule.column.next")}</DataListCell>
          <DataListCell {...SCHEDULE_COLUMN.runs}>{t("threadSchedule.column.runs")}</DataListCell>
          <DataListCell {...SCHEDULE_COLUMN.source}>
            {t("threadSchedule.column.source")}
          </DataListCell>
        </DataListHeader>
      ) : null}
      {groups.map((group) => (
        <ListGroupSection
          key={group.status}
          id={group.status}
          name={t(`threadSchedule.status.${group.status}`, { defaultValue: group.status })}
          count={group.items.length}
          hint={
            SCHEDULE_GROUPS_WITH_HINT.includes(group.status)
              ? t(`threadSchedule.group.hint.${group.status}`)
              : undefined
          }
          defaultCollapsed={SCHEDULE_GROUPS_COLLAPSED.includes(group.status)}
        >
          {group.items.map((item) => (
            <ScheduleRow
              key={item.id}
              item={item}
              threadTitle={titleOf(item.thread_id)}
              onOpenThread={openScheduleThread}
              onSetPaused={(id, paused) => void setPaused(id, paused)}
              onCancel={(id) => void cancel(id)}
              onDelete={(id) => void remove(id)}
            />
          ))}
        </ListGroupSection>
      ))}
    </>
  );
}
