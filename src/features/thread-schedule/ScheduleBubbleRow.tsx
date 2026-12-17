/**
 * 停靠条定时泡泡里的一行（设计稿 schedule-card-slim ⑧）：只留「标题 + 短时间」，标题已含同一时刻时
 * 只写日子（T6）；已暂停的写「已暂停」不写时间。规则、完整时间、距现在、去处、权限都在悬停浮层里；
 * 去处图标和 × 只在悬停或键盘聚焦到这一行时出现（取消失败时常驻，好让人重试）。
 */
import { useState } from "react";
import {
  AlarmClockCheck,
  CalendarClock,
  Loader2,
  MessageSquare,
  SquarePlus,
  X,
} from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { ThreadScheduleDto } from "../../generated/commands";
import { ToneTag } from "../../shared/ui/ToneTag";
import { DOCK_LIST_ICON, DOCK_LIST_ICON_SIZE } from "../chat/composerDock";
import { DockTip } from "../chat/dock-chips/DockTip";
import { SCHEDULE_STATUS, SCHEDULE_TARGET } from "./constants";
import { profileLabelKeyOf, TARGET_LABEL_KEY } from "./scheduleCardText";
import {
  formatScheduleTime,
  relativeLabel,
  ruleSummaryLabel,
  scheduleWhenShort,
} from "./scheduleFormat";
import { ScheduleHoverTip, type ScheduleTipRow } from "./ScheduleHoverTip";
import { cancelThreadSchedule, useThreadScheduleStore } from "./threadScheduleStore";

const RULE_KIND_ONCE = "once";
const BUTTON_ICON_SIZE = 12;
const ROW_CLASS =
  "group/srow flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1 text-caption hover:bg-surface-hover focus-within:bg-surface-hover";
const ROW_MAIN_CLASS = "flex min-w-0 flex-1 items-center gap-1.5 focus-visible:outline-none";
/** 去处图标和 × 平时藏起，悬停 / 聚焦这一行时出现。 */
const ROW_ACTIONS_HIDDEN_CLASS =
  "hidden group-hover/srow:inline-flex group-focus-within/srow:inline-flex";
const ICON_BUTTON_CLASS =
  "inline-flex size-5 shrink-0 items-center justify-center rounded text-fg-subtle enabled:hover:bg-danger-soft enabled:hover:text-danger disabled:cursor-default";

type CancelState = "idle" | "cancelling" | "failed";

export function ScheduleBubbleRow({ item, now }: { item: ThreadScheduleDto; now: number }) {
  const { t } = useTranslation("chat");
  const delayed = useThreadScheduleStore((s) => s.queuedBySchedule[item.id] === true);
  const [cancel, setCancel] = useState<CancelState>("idle");
  const Icon = item.rule_kind === RULE_KIND_ONCE ? AlarmClockCheck : CalendarClock;
  const target =
    item.target === SCHEDULE_TARGET.NEW_THREAD
      ? SCHEDULE_TARGET.NEW_THREAD
      : SCHEDULE_TARGET.ORIGIN_THREAD;
  const TargetIcon = target === SCHEDULE_TARGET.NEW_THREAD ? SquarePlus : MessageSquare;
  const targetLabel = t(TARGET_LABEL_KEY[target]);
  const paused = item.status === SCHEDULE_STATUS.PAUSED;
  const dueAt = paused ? null : item.next_due_at;
  const when = dueAt !== null ? scheduleWhenShort(t, dueAt, now, item.title) : "";
  const profileKey = profileLabelKeyOf(item.permission_profile);
  const tipRows: ScheduleTipRow[] = [
    {
      label: t("thread_schedule.confirm.rule"),
      value: ruleSummaryLabel(t, item.rule_summary, { onceShort: true }),
    },
    ...(dueAt !== null
      ? [
          {
            label: t("thread_schedule.confirm.tip.time"),
            value: formatScheduleTime(t, dueAt, now),
          },
          { label: t("thread_schedule.confirm.tip.fromNow"), value: relativeLabel(t, dueAt, now) },
        ]
      : []),
    { label: t("thread_schedule.confirm.target"), value: targetLabel },
    ...(profileKey ? [{ label: t("thread_schedule.confirm.profile"), value: t(profileKey) }] : []),
  ];
  const cancelLabel =
    cancel === "failed" ? t("thread_schedule.bar.cancelFailed") : t("thread_schedule.bar.cancel");
  const requestCancel = () => {
    setCancel("cancelling");
    cancelThreadSchedule(item.thread_id, item.id).catch(() => setCancel("failed"));
  };
  const actionsClass = cancel === "idle" ? ROW_ACTIONS_HIDDEN_CLASS : "inline-flex";
  return (
    <li className={ROW_CLASS} data-testid="schedule-row">
      <ScheduleHoverTip rows={tipRows} testId="schedule-row-tip" placement="top">
        <span tabIndex={0} className={ROW_MAIN_CLASS} data-testid="schedule-row-main">
          <Icon size={DOCK_LIST_ICON_SIZE} className={DOCK_LIST_ICON} />
          <span className="min-w-0 shrink truncate text-fg-secondary">{item.title}</span>
          {paused ? <ToneTag tone="neutral">{t("thread_schedule.paused")}</ToneTag> : null}
          {delayed ? <ToneTag tone="warning">{t("thread_schedule.delayed")}</ToneTag> : null}
          <span
            className="ml-auto shrink-0 whitespace-nowrap text-fg-subtle tabular-nums"
            data-testid="schedule-row-when"
          >
            {when}
          </span>
        </span>
      </ScheduleHoverTip>
      <span className={`${actionsClass} shrink-0 items-center gap-0.5`}>
        <DockTip asIcon label={targetLabel} className="text-fg-subtle">
          <TargetIcon size={DOCK_LIST_ICON_SIZE} aria-hidden />
        </DockTip>
        <button
          type="button"
          data-testid="schedule-cancel"
          disabled={cancel === "cancelling"}
          onClick={requestCancel}
          className={`${ICON_BUTTON_CLASS} ${cancel === "failed" ? "text-danger" : ""}`}
          title={cancelLabel}
          aria-label={cancelLabel}
        >
          {cancel === "cancelling" ? (
            <Loader2 size={BUTTON_ICON_SIZE} className="animate-spin" />
          ) : (
            <X size={BUTTON_ICON_SIZE} />
          )}
        </button>
      </span>
    </li>
  );
}
