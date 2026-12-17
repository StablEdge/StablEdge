/**
 * 定时确认卡的三块正文（设计稿 schedule-card-slim ①–⑤）：
 * - `ScheduleWhenLine`：一行时间。单次「12月1日 周二 23:00 · 运行一次」，重复「每周五 17:00 · 下次 12月4日」；
 *   高频收成行尾小标签；接下来几次、距现在、时区放进悬停浮层（T1、T2、T5）。
 * - `SchedulePrompt`：要做的事，默认三行截断，长的给「展开全文」。
 * - `HardExceptionHint`：「ⓘ 部分操作需你回来处理」，硬例外列表与「应用需保持运行」放进悬停浮层。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, Info } from "../../shared/ui/icons";
import type { ScheduleCard } from "./scheduleCard";
import {
  SCHEDULE_CARD_ICON_SIZE,
  SCHEDULE_FREQUENCY_TAG_CLASS,
  SCHEDULE_HINT_CLASS,
  SCHEDULE_PROMPT_CLAMP_CHARS,
  SCHEDULE_PROMPT_CLAMP_CLASS,
  SCHEDULE_PROMPT_CLAMP_LINES,
  SCHEDULE_PROMPT_CLASS,
  SCHEDULE_PROMPT_MORE_CLASS,
  SCHEDULE_PROMPT_TEXT_CLASS,
  SCHEDULE_TIP_LIST_CLASS,
  SCHEDULE_WHEN_MAIN_CLASS,
  SCHEDULE_WHEN_ROW_CLASS,
  SCHEDULE_WHEN_SEP_CLASS,
} from "./scheduleCardStyles";
import { frequencyText, hardExceptionLines, keepRunningText } from "./scheduleCardText";
import {
  nextRunBrief,
  nextRunLabel,
  relativeLabel,
  ruleHasTime,
  ruleSummaryLabel,
} from "./scheduleFormat";
import { ScheduleHoverTip, type ScheduleTipRow } from "./ScheduleHoverTip";

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** 悬停浮层的行：重复任务列接下来几次（只第一行写「接下来」），单次任务写时间与距现在。 */
function whenTipRows(t: Translate, card: ScheduleCard, nowMs: number): ScheduleTipRow[] {
  const [first] = card.next_runs;
  const rows: ScheduleTipRow[] = card.recurring
    ? card.next_runs.map((run, index) => ({
        label: index === 0 ? t("thread_schedule.confirm.tip.next") : "",
        value: nextRunLabel(t, run, nowMs),
      }))
    : [
        { label: t("thread_schedule.confirm.tip.time"), value: nextRunLabel(t, first, nowMs) },
        {
          label: t("thread_schedule.confirm.tip.fromNow"),
          value: relativeLabel(t, first.at_ms, nowMs),
        },
      ];
  const frequency = frequencyText(t, card);
  if (frequency) rows.push({ label: t("thread_schedule.confirm.tip.frequency"), value: frequency });
  if (card.timezone) {
    rows.push({ label: t("thread_schedule.confirm.tip.timezone"), value: card.timezone });
  }
  return rows;
}

export function ScheduleWhenLine({ card, nowMs }: { card: ScheduleCard; nowMs: number }) {
  const { t } = useTranslation("chat");
  const [first] = card.next_runs;
  const rule = ruleSummaryLabel(t, card.rule_summary, { onceShort: true });
  const main = card.recurring ? rule : nextRunLabel(t, first, nowMs);
  const rest = card.recurring
    ? t("thread_schedule.confirm.nextBrief", {
        when: nextRunBrief(t, first, ruleHasTime(card.rule_summary), nowMs),
      })
    : rule;
  const frequencyTag =
    card.runs_per_day !== null
      ? t("thread_schedule.confirm.frequencyShort", { count: card.runs_per_day })
      : t("thread_schedule.confirm.frequencyHigh");
  return (
    <div className={SCHEDULE_WHEN_ROW_CLASS} data-testid="schedule-confirm-when">
      <ScheduleHoverTip rows={whenTipRows(t, card, nowMs)} testId="schedule-confirm-when-tip">
        <span
          tabIndex={0}
          className={SCHEDULE_WHEN_MAIN_CLASS}
          data-testid={card.recurring ? "schedule-confirm-rule" : "schedule-confirm-next-run"}
        >
          {main}
        </span>
      </ScheduleHoverTip>
      <span className={SCHEDULE_WHEN_SEP_CLASS} aria-hidden>
        ·
      </span>
      <span data-testid={card.recurring ? "schedule-confirm-next-run" : "schedule-confirm-rule"}>
        {rest}
      </span>
      {card.high_frequency ? (
        <span
          className={SCHEDULE_FREQUENCY_TAG_CLASS}
          data-testid="schedule-confirm-high-frequency"
        >
          {frequencyTag}
        </span>
      ) : null}
    </div>
  );
}

function needsClamp(prompt: string): boolean {
  return (
    prompt.split("\n").length > SCHEDULE_PROMPT_CLAMP_LINES ||
    prompt.length > SCHEDULE_PROMPT_CLAMP_CHARS
  );
}

export function SchedulePrompt({ prompt }: { prompt: string }) {
  const { t } = useTranslation("chat");
  const [expanded, setExpanded] = useState(false);
  const clampable = needsClamp(prompt);
  const clamped = clampable && !expanded;
  const More = expanded ? ChevronUp : ChevronDown;
  return (
    <div className={SCHEDULE_PROMPT_CLASS}>
      <p
        aria-label={t("thread_schedule.confirm.prompt")}
        className={`${SCHEDULE_PROMPT_TEXT_CLASS} ${clamped ? SCHEDULE_PROMPT_CLAMP_CLASS : ""}`}
        data-testid="schedule-confirm-prompt"
        data-clamped={clamped || undefined}
      >
        {prompt}
      </p>
      {clampable ? (
        <button
          type="button"
          aria-expanded={expanded}
          data-testid="schedule-confirm-prompt-toggle"
          className={SCHEDULE_PROMPT_MORE_CLASS}
          onClick={() => setExpanded(!expanded)}
        >
          {t(expanded ? "thread_schedule.confirm.collapse" : "thread_schedule.confirm.expand")}
          <More size={SCHEDULE_CARD_ICON_SIZE} />
        </button>
      ) : null}
    </div>
  );
}

export function HardExceptionHint({ card }: { card: ScheduleCard }) {
  const { t } = useTranslation("chat");
  const lines = hardExceptionLines(t, card);
  const keepRunning = keepRunningText(t, card);
  const intro = t("thread_schedule.confirm.hardExceptions");
  const description = [...(lines.length > 0 ? [intro, ...lines] : []), keepRunning].join("\n");
  const extra = (
    <>
      {lines.length > 0 ? (
        <>
          <p>{intro}</p>
          <ul className={SCHEDULE_TIP_LIST_CLASS} data-testid="schedule-confirm-hard-exceptions">
            {lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </>
      ) : null}
      <p data-testid="schedule-confirm-keep-running">{keepRunning}</p>
    </>
  );
  return (
    <ScheduleHoverTip
      extra={extra}
      description={description}
      testId="schedule-confirm-hint-tip"
      placement="top"
    >
      <span tabIndex={0} className={SCHEDULE_HINT_CLASS} data-testid="schedule-confirm-hint">
        <Info size={SCHEDULE_CARD_ICON_SIZE} />
        {t("thread_schedule.confirm.hardExceptionsHint")}
      </span>
    </ScheduleHoverTip>
  );
}
