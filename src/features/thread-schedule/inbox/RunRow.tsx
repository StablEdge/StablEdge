/**
 * 运行记录的一行（设计稿 v3）：未读点 | 定时 + 结果 | 状态 | 计划时间。点行查看这次运行。
 * 未读醒目（品牌色圆点 + 加粗标题）；延迟执行挂一个 warning 标签；结果说明依次取被拦下的步骤、错误码、摘要。
 *
 * 悬停 / 行内聚焦时「计划时间」那一格换成操作（`RUN_ACTIONS_CLASS`），状态标签始终完整可见（用户 11-23）。
 * 所以这里不用 `DataListRow` 的浮层，自己拼 `<li>`，行与主区域的样式仍取 `dataList` 常量。
 * 「在本对话继续」只在 `needs_attention` 上出现，只预填输入框（见 `runActions.continueInThread`）；
 * 平时靠黄色「需要你处理」和蓝点提醒。
 */
import { Check, CornerDownRight, MessageSquare } from "../../../shared/ui/icons";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { ThreadScheduleRunDto } from "../../../generated/commands";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import {
  DATA_LIST_CELL_INLINE_CLASS,
  DATA_LIST_CELL_META_CLASS,
  DATA_LIST_CELL_SUBTLE_CLASS,
  DATA_LIST_ROW_CLASS,
  DATA_LIST_ROW_MAIN_CLASS,
  DataListCell,
} from "../../../shared/ui/dataList";
import { StatusTag } from "../../../shared/ui/StatusTag";
import { ToneTag } from "../../../shared/ui/ToneTag";
import { formatScheduleTime, scheduleWhenShort } from "../scheduleFormat";
import { RUN_STATUS, SCHEDULE_I18N_NS } from "./constants";
import {
  ROW_ICON_SIZE,
  RUN_ACTIONS_CLASS,
  RUN_COLUMN,
  RUN_DUE_IDLE_CLASS,
  RUN_HINT_ATTENTION_CLASS,
  RUN_HINT_CLASS,
  RUN_HINT_ERROR_CLASS,
  RUN_HINT_SUMMARY_CLASS,
  RUN_ROW_HOST_CLASS,
  RUN_ROW_MAIN_CLASS,
} from "./listLayout";
import { RowIconButton } from "./RowIconButton";
import { attentionReasonText } from "./scheduleNotifications";
import { runStatusTone } from "./tones";

export interface RunRowProps {
  run: ThreadScheduleRunDto;
  onOpen: (run: ThreadScheduleRunDto) => void;
  onContinue: (run: ThreadScheduleRunDto) => void;
  onMarkRead: (runId: string) => void;
}

/** 标题后那句结果说明与它的字色：被拦下的步骤 > 错误码 > 摘要。 */
function resultHint(
  run: ThreadScheduleRunDto,
  t: TFunction,
): { text: string; tone: string } | null {
  const reasons = attentionReasonText(run.attention_reason, t);
  if (reasons) {
    return {
      text: t("threadSchedule.runs.attention", { reasons }),
      tone: RUN_HINT_ATTENTION_CLASS,
    };
  }
  if (run.error_code) {
    const text = t("threadSchedule.runs.error", { code: run.error_code });
    return { text, tone: RUN_HINT_ERROR_CLASS };
  }
  return run.summary ? { text: run.summary, tone: RUN_HINT_SUMMARY_CLASS } : null;
}

export function RunRow({ run, onOpen, onContinue, onMarkRead }: RunRowProps) {
  const { t } = useTranslation(SCHEDULE_I18N_NS);
  const hint = resultHint(run, t);
  // 计划时间用短写法（「昨天 09:00」），完整时间放悬停（设计稿 schedule-card-slim T3）。
  const now = Date.now();
  const dueAt = scheduleWhenShort(t, run.due_at, now);
  const dueAtFull = formatScheduleTime(t, run.due_at, now);

  return (
    <li
      data-run-id={run.id}
      data-unread={run.unread || undefined}
      className={`${DATA_LIST_ROW_CLASS} ${RUN_ROW_HOST_CLASS}`}
    >
      <button
        type="button"
        onClick={() => onOpen(run)}
        className={`${DATA_LIST_ROW_MAIN_CLASS} ${RUN_ROW_MAIN_CLASS}`}
      >
        <DataListCell {...RUN_COLUMN.unread}>
          {run.unread ? <span aria-hidden className="h-2 w-2 rounded-full bg-brand-500" /> : null}
          {run.unread ? <span className="sr-only">{t("threadSchedule.runs.unread")}</span> : null}
        </DataListCell>
        <DataListCell {...RUN_COLUMN.title} className={DATA_LIST_CELL_INLINE_CLASS}>
          <span
            className={`min-w-0 shrink truncate text-body ${run.unread ? "font-semibold text-fg" : "text-fg-secondary"}`}
          >
            {run.title_snapshot}
          </span>
          {run.delayed ? (
            <ToneTag tone="warning">{t("threadSchedule.runs.delayed")}</ToneTag>
          ) : null}
          {hint ? (
            <span className={`${RUN_HINT_CLASS} ${hint.tone}`} title={hint.text}>
              {hint.text}
            </span>
          ) : null}
        </DataListCell>
        <DataListCell {...RUN_COLUMN.status}>
          <StatusTag tone={runStatusTone(run.status)}>
            {t(`threadSchedule.runStatus.${run.status}`, { defaultValue: run.status })}
          </StatusTag>
        </DataListCell>
        <DataListCell
          {...RUN_COLUMN.due}
          className={`${DATA_LIST_CELL_META_CLASS} ${DATA_LIST_CELL_SUBTLE_CLASS} ${RUN_DUE_IDLE_CLASS}`}
          title={t("threadSchedule.runs.dueAt", { time: dueAtFull })}
        >
          {dueAt}
        </DataListCell>
      </button>
      <div className={RUN_ACTIONS_CLASS}>
        {run.status === RUN_STATUS.NEEDS_ATTENTION ? (
          <ActionButton
            variant={ACTION_BUTTON_VARIANT.PRIMARY}
            icon={<CornerDownRight size={ROW_ICON_SIZE} aria-hidden />}
            onClick={() => onContinue(run)}
          >
            {t("threadSchedule.action.continue")}
          </ActionButton>
        ) : null}
        <RowIconButton
          label={t("threadSchedule.action.openRun")}
          icon={<MessageSquare size={ROW_ICON_SIZE} aria-hidden />}
          onClick={() => onOpen(run)}
        />
        {run.unread ? (
          <RowIconButton
            label={t("threadSchedule.action.markRead")}
            icon={<Check size={ROW_ICON_SIZE} aria-hidden />}
            onClick={() => onMarkRead(run.id)}
          />
        ) : null}
      </div>
    </li>
  );
}
