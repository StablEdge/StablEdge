/**
 * 停靠条里的两个定时胶囊（与 sleep 定时唤醒同属后台任务）：
 * - 本对话正在跑定时轮时，「定时运行中」+ 停止按钮，泡泡里是无人值守提示
 *   （这一轮不收插话，期间发的消息排到这一轮结束后发送）；
 * - 本对话名下的定时项（设计稿 schedule-card-slim ⑦⑧）：胶囊写「N 个定时任务 · 倒计时」（取最近
 *   一个，已暂停的不算）；泡泡头只写归属「本对话的定时任务」加任务中心入口，不再复述件数和下次（T8）；
 *   每行见 `ScheduleBubbleRow`。
 */
import { useEffect, useState } from "react";
import { CalendarClock, ChevronRight, Loader2, Square } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { ToneTag } from "../../shared/ui/ToneTag";
import { DOCK_BUTTON, DOCK_LIST_ICON_SIZE } from "../chat/composerDock";
import { DOCK_CHIP_ICON_SIZE } from "../chat/dock-chips/constants";
import { DockChip } from "../chat/dock-chips/DockChip";
import { MINUTE_MS, SCHEDULE_STATUS } from "./constants";
import { relativeLabel } from "./scheduleFormat";
import { ScheduleBubbleRow } from "./ScheduleBubbleRow";
import { stopScheduledRun } from "./runWatcher";
import { requestScheduleCenter } from "./titlebar/scheduleCenterRequest";
import {
  EMPTY_SCHEDULES,
  loadThreadSchedules,
  useThreadScheduleStore,
  type ActiveScheduledRun,
} from "./threadScheduleStore";

const MANAGE_ICON_SIZE = 12;
const MANAGE_LINK_CLASS =
  "inline-flex shrink-0 items-center gap-0.5 rounded px-1 text-micro text-fg-subtle hover:bg-surface-hover hover:text-fg-secondary";

/** 每分钟刷新一次「X 分钟后」。 */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), MINUTE_MS);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function RunningScheduleRow({ threadId, run }: { threadId: string; run: ActiveScheduledRun }) {
  const { t } = useTranslation("chat");
  const [stopping, setStopping] = useState(false);
  const stopLabel = t("thread_schedule.bar.stop");
  const stop = (
    <button
      type="button"
      data-testid="schedule-running-stop"
      disabled={stopping}
      onClick={() => {
        setStopping(true);
        stopScheduledRun(threadId);
      }}
      className={DOCK_BUTTON.danger}
      title={stopLabel}
    >
      <Square size={DOCK_LIST_ICON_SIZE} className="shrink-0" />
      {stopLabel}
    </button>
  );
  return (
    <DockChip
      kind="schedRun"
      testId="schedule-running-row"
      running
      icon={<Loader2 size={DOCK_CHIP_ICON_SIZE} className="animate-spin" />}
      segments={[
        { id: "title", content: t("dock.chip.schedRun") },
        { id: "run", content: run.title, title: run.title },
        { id: "hint", content: t("dock.chip.schedRunHint"), secondary: true },
      ]}
      quickActions={stop}
      bubble={{
        title: t("thread_schedule.bar.running"),
        secondary: run.title,
        secondaryTitle: run.title,
        end: run.delayed ? (
          <ToneTag tone="warning">{t("thread_schedule.delayed")}</ToneTag>
        ) : undefined,
      }}
    >
      <p className="px-1.5 py-1 text-caption text-fg-subtle">
        {t("thread_schedule.bar.unattendedHint")}
      </p>
    </DockChip>
  );
}

export function ScheduleBarSection({ threadId }: { threadId: string }) {
  const { t } = useTranslation("chat");
  const schedules = useThreadScheduleStore((s) => s.byThread[threadId] ?? EMPTY_SCHEDULES);
  const activeRun = useThreadScheduleStore((s) => s.activeRunByThread[threadId]);
  const now = useNow();
  useEffect(() => {
    void loadThreadSchedules(threadId);
  }, [threadId]);
  const items = schedules.filter((item) => item.status !== SCHEDULE_STATUS.CANCELLED);
  // 倒计时取最近一个；已暂停的不算（它的 next_due_at 不会到点）。
  const upcoming = items
    .filter((item) => item.status !== SCHEDULE_STATUS.PAUSED)
    .map((item) => item.next_due_at)
    .filter((at): at is number => at !== null && Number.isFinite(at))
    .sort((a, b) => a - b)[0];
  const summary = t("thread_schedule.bar.summary", { count: items.length });
  const countdown = upcoming !== undefined ? relativeLabel(t, upcoming, now) : undefined;
  const manage = (
    <button
      type="button"
      data-testid="schedule-bar-manage"
      className={MANAGE_LINK_CLASS}
      onClick={requestScheduleCenter}
    >
      {t("thread_schedule.bar.manage")}
      <ChevronRight size={MANAGE_ICON_SIZE} />
    </button>
  );
  return (
    <>
      {activeRun ? <RunningScheduleRow threadId={threadId} run={activeRun} /> : null}
      {items.length > 0 ? (
        <DockChip
          kind="schedList"
          testId="schedule-bar-section"
          running
          icon={<CalendarClock size={DOCK_CHIP_ICON_SIZE} />}
          segments={[
            { id: "title", content: summary },
            ...(countdown ? [{ id: "next", content: countdown, secondary: true }] : []),
          ]}
          bubble={{ title: t("thread_schedule.bar.bubbleTitle"), end: manage }}
        >
          <ul className="space-y-0.5">
            {items.map((item) => (
              <ScheduleBubbleRow key={item.id} item={item} now={now} />
            ))}
          </ul>
        </DockChip>
      ) : null}
    </>
  );
}
