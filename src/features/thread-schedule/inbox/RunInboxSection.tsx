/**
 * 「运行记录」子页（设计稿 v3）：工具条（子页切换 + 全部 / 未读快筛 + 全部已读）、表头、按到点那天分的组
 * （今天 / 更早）、加载更多。「未读」看全部未读（第一页之外的由 `loadUnreadRuns` 取齐），不分页。
 */
import { Inbox } from "../../../shared/ui/icons";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import { DataListCell, DataListHeader } from "../../../shared/ui/dataList";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { PageFilterChips } from "../../../shared/ui/PageHeader";
import { SCHEDULE_EMPTY_ICON_SIZE, SCHEDULE_I18N_NS } from "./constants";
import { useScheduleInboxStore } from "./inboxStore";
import {
  RUN_COLUMN,
  RUN_VIEW,
  TOOLBAR_CLASS,
  TOOLBAR_RIGHT_CLASS,
  type RunView,
} from "./listLayout";
import { ListGroupSection } from "./ListGroupSection";
import { groupRunsByDay, visibleRuns } from "./runGroups";
import { continueInThread, openRunThread } from "./runActions";
import { RunRow } from "./RunRow";

export function RunInboxSection({ tabs }: { tabs: ReactNode }) {
  const { t } = useTranslation(SCHEDULE_I18N_NS);
  const [view, setView] = useState<RunView>(RUN_VIEW.ALL);
  // 分「今天 / 更早」用进页那一刻；页面开着跨过零点不重排，切页回来即更新。
  const [now] = useState(() => Date.now());
  const s = useScheduleInboxStore(
    useShallow((state) => ({
      runs: state.runs,
      unreadExtra: state.unreadExtra,
      loaded: state.runsLoaded,
      nextBefore: state.nextBefore,
      loadingMore: state.loadingMore,
      unreadTotal: state.unreadTotal,
      loadMoreRuns: state.loadMoreRuns,
      loadUnreadRuns: state.loadUnreadRuns,
      markRead: state.markRead,
      markAllRead: state.markAllRead,
    })),
  );
  const { loadUnreadRuns, unreadTotal } = s;
  useEffect(() => {
    if (view === RUN_VIEW.UNREAD) void loadUnreadRuns();
  }, [view, unreadTotal, loadUnreadRuns]);

  const list = visibleRuns(view, s.runs, s.unreadExtra);
  const sections = groupRunsByDay(list, now);
  const unreadOnly = view === RUN_VIEW.UNREAD;

  return (
    <>
      <div className={TOOLBAR_CLASS}>
        {tabs}
        <PageFilterChips
          label={t("threadSchedule.runs.filter")}
          items={[
            { id: RUN_VIEW.ALL, label: t("threadSchedule.filter.all") },
            { id: RUN_VIEW.UNREAD, label: t("threadSchedule.runs.unread") },
          ]}
          value={view}
          onChange={setView}
        />
        {unreadTotal > 0 ? (
          <ActionButton
            variant={ACTION_BUTTON_VARIANT.GHOST}
            className={TOOLBAR_RIGHT_CLASS}
            onClick={() => void s.markAllRead()}
          >
            {t("threadSchedule.runs.markAllRead")}
          </ActionButton>
        ) : null}
      </div>
      {s.loaded && list.length === 0 ? (
        <EmptyState
          icon={<Inbox size={SCHEDULE_EMPTY_ICON_SIZE} strokeWidth={1.2} />}
          title={t(unreadOnly ? "threadSchedule.runs.noUnread" : "threadSchedule.runs.empty")}
        />
      ) : null}
      {sections.length > 0 ? (
        <DataListHeader aria-hidden>
          <DataListCell {...RUN_COLUMN.unread} />
          <DataListCell {...RUN_COLUMN.title}>{t("threadSchedule.column.run")}</DataListCell>
          <DataListCell {...RUN_COLUMN.status}>{t("threadSchedule.column.status")}</DataListCell>
          <DataListCell {...RUN_COLUMN.due}>{t("threadSchedule.column.due")}</DataListCell>
        </DataListHeader>
      ) : null}
      {sections.map((section) => (
        <ListGroupSection
          key={section.key}
          id={section.key}
          name={t(`threadSchedule.runs.group.${section.key}`)}
          count={section.runs.length}
        >
          {section.runs.map((run) => (
            <RunRow
              key={run.id}
              run={run}
              onOpen={openRunThread}
              onContinue={continueInThread}
              onMarkRead={(id) => void s.markRead([id])}
            />
          ))}
        </ListGroupSection>
      ))}
      {!unreadOnly && s.nextBefore !== null ? (
        <div className="flex justify-center">
          <ActionButton disabled={s.loadingMore} onClick={() => void s.loadMoreRuns()}>
            {t(s.loadingMore ? "threadSchedule.runs.loading" : "threadSchedule.runs.loadMore")}
          </ActionButton>
        </div>
      ) : null}
    </>
  );
}
