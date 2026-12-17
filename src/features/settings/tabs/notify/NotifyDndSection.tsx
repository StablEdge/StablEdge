import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  dndClockOptions,
  morningClockText,
  nextMorningUntil,
  pauseForHoursUntil,
  untilClockText,
} from "../../../os-notify/dndTime";
import {
  readDndUntil,
  setDndSchedule,
  setDndUntil,
  useDndSchedule,
  useDndUntilRaw,
  type DndSchedule,
} from "../../../os-notify/notifyPrefs";
import { DND_PAUSE_HOURS, NOTIFY_PREF_KEY } from "../../../os-notify/osNotifyConstants";
import {
  SettingsActionButton,
  SettingsControlRow,
  SettingsDropdown,
  SettingsSection,
  SettingsToggleRow,
} from "../../ui/SettingsRows";

/**
 * 暂停中：到点时刷新一次，界面回到「暂停」两个按钮。`now` 只在到点时更新：新写的暂停时刻一定晚于它，
 * 还会被当成暂停中。
 */
function usePausedUntil(): number | null {
  const raw = useDndUntilRaw();
  const [now, setNow] = useState(() => Date.now());
  const until = readDndUntil({ [NOTIFY_PREF_KEY.DND_UNTIL]: raw ?? "" }, now);
  useEffect(() => {
    if (until === null) return;
    const timer = setTimeout(() => setNow(Date.now()), until - Date.now());
    return () => clearTimeout(timer);
  }, [until]);
  return until;
}

function ScheduleRows({ disabled }: { disabled: boolean }) {
  const { t } = useTranslation("settings");
  const schedule = useDndSchedule();
  const options = useMemo(
    () => dndClockOptions().map((clock) => ({ value: clock, label: clock })),
    [],
  );
  const update = (patch: Partial<DndSchedule>) => setDndSchedule({ ...schedule, ...patch });
  return (
    <>
      <SettingsToggleRow
        title={t("osNotify.dnd.schedule.title")}
        description={t("osNotify.dnd.schedule.desc")}
        checked={schedule.enabled}
        disabled={disabled}
        onChange={(enabled) => update({ enabled })}
      />
      {schedule.enabled ? (
        <SettingsControlRow title={t("osNotify.dnd.range.title")}>
          <div className="flex items-center gap-2">
            <SettingsDropdown
              value={schedule.start}
              options={options}
              disabled={disabled}
              ariaLabel={t("osNotify.dnd.start")}
              onChange={(start) => update({ start })}
            />
            <span className="shrink-0 text-fg-muted">{t("osNotify.dnd.rangeSeparator")}</span>
            <SettingsDropdown
              value={schedule.end}
              options={options}
              disabled={disabled}
              ariaLabel={t("osNotify.dnd.end")}
              onChange={(end) => update({ end })}
            />
          </div>
        </SettingsControlRow>
      ) : null}
    </>
  );
}

function PauseRow({ disabled }: { disabled: boolean }) {
  const { t } = useTranslation("settings");
  const until = usePausedUntil();
  if (until !== null) {
    return (
      <SettingsControlRow
        title={t("osNotify.dnd.pause.title")}
        description={t("osNotify.dnd.pausedUntil", { time: untilClockText(until) })}
      >
        <SettingsActionButton disabled={disabled} onClick={() => setDndUntil(null)}>
          {t("osNotify.dnd.resume")}
        </SettingsActionButton>
      </SettingsControlRow>
    );
  }
  return (
    <SettingsControlRow title={t("osNotify.dnd.pause.title")}>
      <div className="flex items-center gap-2">
        <SettingsActionButton
          inline
          disabled={disabled}
          onClick={() => setDndUntil(pauseForHoursUntil(Date.now()))}
        >
          {t("osNotify.dnd.pause.hours", { count: DND_PAUSE_HOURS })}
        </SettingsActionButton>
        <SettingsActionButton
          inline
          disabled={disabled}
          onClick={() => setDndUntil(nextMorningUntil(Date.now()))}
        >
          {t("osNotify.dnd.pause.morning", { time: morningClockText() })}
        </SettingsActionButton>
      </div>
    </SettingsControlRow>
  );
}

/**
 * 免打扰（系统通知方案第 6 节，用户定 D8：默认关，打开时预填 22:00–08:00）：时段内信息类不弹，需要你
 * 处理的只进通知中心、不响；临时暂停到点自动恢复。判断都在宿主，这里只写偏好。
 */
export function NotifyDndSection({ disabled }: { disabled: boolean }) {
  const { t } = useTranslation("settings");
  return (
    <SettingsSection title={t("osNotify.dnd.title")}>
      <ScheduleRows disabled={disabled} />
      <PauseRow disabled={disabled} />
    </SettingsSection>
  );
}
