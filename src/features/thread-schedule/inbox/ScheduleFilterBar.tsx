/**
 * 定时列表顶部的搜索与筛选（同待办页 `IssueFilterBar`）：搜索平时只是放大镜，点开才展开；
 * 「筛选」弹出层里按来源对话 / 去处 / 状态单选，生效时按钮写「筛选 · N」并出现「清空」。右端是件数。
 */
import { ListFilter } from "../../../shared/ui/icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FIELD_SELECT_CLASS } from "../../../shared/ui/fieldControlStyles";
import { DropdownShell } from "../../../shared/ui/overlay/DropdownShell";
import { PageCount, PageFilterChips } from "../../../shared/ui/PageHeader";
import {
  PAGE_FILTER_BUTTON_ACTIVE_CLASS,
  PAGE_FILTER_BUTTON_CLASS,
  PAGE_FILTER_CLEAR_CLASS,
  PAGE_FILTER_ICON_SIZE,
  PAGE_FILTER_PANEL_CLASS,
  PAGE_FILTER_POPOVER_OFFSET,
  PAGE_FILTER_SECTION_TITLE_CLASS,
} from "../../../shared/ui/pageHeaderStyles";
import { PageSearchToggle } from "../../../shared/ui/PageSearchToggle";
import { FILTER_ALL, SCHEDULE_I18N_NS, SCHEDULE_STATUS, SCHEDULE_TARGET } from "./constants";
import { SCHEDULE_QUERY_MAX_CHARS } from "./listLayout";
import {
  activeFacetCount,
  DEFAULT_SCHEDULE_FILTER,
  isScheduleFilterActive,
  type ScheduleFilter,
} from "./scheduleFilters";

const TARGET_FILTERS = [FILTER_ALL, SCHEDULE_TARGET.ORIGIN_THREAD, SCHEDULE_TARGET.NEW_THREAD];
const STATUS_FILTERS = [
  FILTER_ALL,
  SCHEDULE_STATUS.ACTIVE,
  SCHEDULE_STATUS.PAUSED,
  SCHEDULE_STATUS.CANCELLED,
];

export interface ScheduleFilterBarProps {
  filter: ScheduleFilter;
  onChange: (patch: Partial<ScheduleFilter>) => void;
  /** 列表里出现过的来源对话。 */
  threadIds: readonly string[];
  threadTitleOf: (threadId: string) => string;
  /** 筛选后还剩几项。 */
  matched: number;
}

export function ScheduleFilterBar({
  filter,
  onChange,
  threadIds,
  threadTitleOf,
  matched,
}: ScheduleFilterBarProps) {
  const { t } = useTranslation(SCHEDULE_I18N_NS);
  const [open, setOpen] = useState(false);
  const facets = activeFacetCount(filter);
  const labelFor = (prefix: string, id: string) =>
    id === FILTER_ALL ? t("threadSchedule.filter.all") : t(`${prefix}.${id}`);

  return (
    <>
      <PageSearchToggle
        value={filter.query}
        maxLength={SCHEDULE_QUERY_MAX_CHARS}
        label={t("threadSchedule.filter.search")}
        closeLabel={t("threadSchedule.filter.searchClose")}
        onChange={(query) => onChange({ query })}
      />
      <DropdownShell
        open={open}
        onOpenChange={setOpen}
        role="dialog"
        offset={PAGE_FILTER_POPOVER_OFFSET}
        className={PAGE_FILTER_PANEL_CLASS}
        floatingProps={{ "aria-label": t("threadSchedule.filter.open") }}
        trigger={({ ref, getReferenceProps }) => (
          <button
            {...getReferenceProps()}
            ref={ref}
            type="button"
            aria-expanded={open}
            data-testid="thread-schedule-filter-button"
            className={`${PAGE_FILTER_BUTTON_CLASS} ${facets > 0 ? PAGE_FILTER_BUTTON_ACTIVE_CLASS : ""}`}
          >
            <ListFilter size={PAGE_FILTER_ICON_SIZE} aria-hidden />
            {facets > 0
              ? t("threadSchedule.filter.openCount", { count: facets })
              : t("threadSchedule.filter.open")}
          </button>
        )}
      >
        <section>
          <h4 className={PAGE_FILTER_SECTION_TITLE_CLASS}>{t("threadSchedule.filter.thread")}</h4>
          <select
            aria-label={t("threadSchedule.filter.thread")}
            className={FIELD_SELECT_CLASS}
            value={filter.threadId}
            onChange={(event) => onChange({ threadId: event.target.value })}
          >
            <option value={FILTER_ALL}>{t("threadSchedule.filter.allThreads")}</option>
            {threadIds.map((id) => (
              <option key={id} value={id}>
                {threadTitleOf(id) || t("threadSchedule.thread.unknown")}
              </option>
            ))}
          </select>
        </section>
        <section>
          <h4 className={PAGE_FILTER_SECTION_TITLE_CLASS}>{t("threadSchedule.column.target")}</h4>
          <PageFilterChips
            label={t("threadSchedule.filter.target")}
            variant="panel"
            items={TARGET_FILTERS.map((id) => ({
              id,
              label: labelFor("threadSchedule.target", id),
            }))}
            value={filter.target}
            onChange={(target) => onChange({ target })}
          />
        </section>
        <section>
          <h4 className={PAGE_FILTER_SECTION_TITLE_CLASS}>{t("threadSchedule.column.status")}</h4>
          <PageFilterChips
            label={t("threadSchedule.filter.status")}
            variant="panel"
            items={STATUS_FILTERS.map((id) => ({
              id,
              label: labelFor("threadSchedule.status", id),
            }))}
            value={filter.status}
            onChange={(status) => onChange({ status })}
          />
        </section>
      </DropdownShell>
      {isScheduleFilterActive(filter) ? (
        <button
          type="button"
          className={PAGE_FILTER_CLEAR_CLASS}
          onClick={() => onChange(DEFAULT_SCHEDULE_FILTER)}
        >
          {t("threadSchedule.filter.clear")}
        </button>
      ) : null}
      <PageCount>{t("threadSchedule.list.count", { count: matched })}</PageCount>
    </>
  );
}
