/**
 * 定时列表的一行（设计稿 v3，同待办页的表格行）：状态图标 | 标题 + 规则 | 去处 | 下次运行 | 已运行 | 来源对话。
 * 点行打开来源对话；悬停 / 行内聚焦时右端浮出只有图标的操作（`ScheduleRowActions`）。
 * 循环定时永不过期（Q-20），这里没有过期 / 续期。
 * 时间写法（设计稿 schedule-card-slim ⑨）：单次规则只写「运行一次」，下次运行列用短写法「今天 23:00」
 * （悬停看完整时间），已暂停的在这一列写「已暂停」。
 */
import { useTranslation } from "react-i18next";
import type { ThreadScheduleDto } from "../../../generated/commands";
import {
  DATA_LIST_CELL_HINT_CLASS,
  DATA_LIST_CELL_INLINE_CLASS,
  DATA_LIST_CELL_META_CLASS,
  DATA_LIST_CELL_SECONDARY_CLASS,
  DATA_LIST_CELL_SUBTLE_CLASS,
  DATA_LIST_CELL_TITLE_CLASS,
  DataListCell,
  DataListRow,
} from "../../../shared/ui/dataList";
import { formatScheduleTime, ruleSummaryLabel, scheduleWhenShort } from "../scheduleFormat";
import { SCHEDULE_I18N_NS, SCHEDULE_STATUS } from "./constants";
import { SCHEDULE_ACTIONS_OVERLAY_CLASS, SCHEDULE_COLUMN } from "./listLayout";
import { ScheduleRowActions, type ScheduleRowActionHandlers } from "./ScheduleRowActions";
import { ScheduleStatusGlyph } from "./ScheduleStatusGlyph";

export interface ScheduleRowProps extends ScheduleRowActionHandlers {
  item: ThreadScheduleDto;
  /** 来源对话当前标题（找不到时为空串）。 */
  threadTitle: string;
}

export function ScheduleRow({ item, threadTitle, ...handlers }: ScheduleRowProps) {
  const { t } = useTranslation(SCHEDULE_I18N_NS);
  const source = threadTitle || t("threadSchedule.thread.unknown");
  const rule = ruleSummaryLabel(t, item.rule_summary, { onceShort: true });
  const now = Date.now();
  const paused = item.status === SCHEDULE_STATUS.PAUSED;
  const nextAt = paused
    ? t("threadSchedule.status.paused")
    : item.next_due_at !== null
      ? scheduleWhenShort(t, item.next_due_at, now)
      : t("threadSchedule.item.noNext");
  const nextTitle =
    !paused && item.next_due_at !== null ? formatScheduleTime(t, item.next_due_at, now) : undefined;

  return (
    <DataListRow
      data-schedule-id={item.id}
      data-status={item.status}
      onActivate={() => handlers.onOpenThread(item.thread_id)}
      trailingPlacement="overlay"
      trailingClassName={SCHEDULE_ACTIONS_OVERLAY_CLASS}
      trailing={<ScheduleRowActions item={item} {...handlers} />}
    >
      <DataListCell {...SCHEDULE_COLUMN.status}>
        <ScheduleStatusGlyph status={item.status} />
      </DataListCell>
      <DataListCell {...SCHEDULE_COLUMN.title} className={DATA_LIST_CELL_INLINE_CLASS}>
        <span className={DATA_LIST_CELL_TITLE_CLASS}>{item.title}</span>
        <span className={DATA_LIST_CELL_HINT_CLASS} title={rule}>
          {rule}
        </span>
      </DataListCell>
      <DataListCell {...SCHEDULE_COLUMN.target} className={DATA_LIST_CELL_SECONDARY_CLASS}>
        {t(`threadSchedule.target.${item.target}`, { defaultValue: item.target })}
      </DataListCell>
      <DataListCell
        {...SCHEDULE_COLUMN.next}
        className={`${DATA_LIST_CELL_META_CLASS} ${DATA_LIST_CELL_SUBTLE_CLASS}`}
        title={nextTitle}
      >
        {nextAt}
      </DataListCell>
      <DataListCell
        {...SCHEDULE_COLUMN.runs}
        className={`${DATA_LIST_CELL_META_CLASS} ${DATA_LIST_CELL_SUBTLE_CLASS}`}
        title={t("threadSchedule.item.runCount", { count: item.run_count })}
      >
        {item.run_count}
      </DataListCell>
      <DataListCell
        {...SCHEDULE_COLUMN.source}
        className={DATA_LIST_CELL_SECONDARY_CLASS}
        title={t("threadSchedule.item.source", { title: source })}
      >
        {source}
      </DataListCell>
    </DataListRow>
  );
}
