/**
 * 通知设置的读写（UI 偏好表，键和值的格式见 `osNotifyConstants.ts` 与宿主 `notify::prefs`）。
 *
 * 开关、免打扰、隐私档都由宿主统一判断，前端只负责写；读只用于设置页显示，和前端自己算的逾期汇总
 * （N3）要不要发。值读不懂时按默认处理，和宿主一致。
 */
import type { NotifyTopic } from "../../generated/commands";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import {
  DND_DEFAULT_END,
  DND_DEFAULT_START,
  NOTIFY_PREF_CLEARED,
  NOTIFY_PREF_FALSE,
  NOTIFY_PREF_KEY,
  NOTIFY_PREF_TRUE,
  NOTIFY_PREVIEW,
  NOTIFY_PREVIEW_ORDER,
  NOTIFY_TOPIC,
  type NotifyPreviewLevel,
} from "./osNotifyConstants";

type PrefValues = Readonly<Record<string, string>>;

export interface DndSchedule {
  enabled: boolean;
  /** 本机时间 `HH:MM`；`end` 早于 `start` 时跨零点。 */
  start: string;
  end: string;
}

export const DEFAULT_DND_SCHEDULE: DndSchedule = {
  enabled: false,
  start: DND_DEFAULT_START,
  end: DND_DEFAULT_END,
};

const CLOCK_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export function topicPrefKey(topic: NotifyTopic): string {
  return `${NOTIFY_PREF_KEY.TOPIC_PREFIX}${topic}`;
}

/** 开关值：只认 `"true"` / `"false"`，别的（含缺失）都按默认开。 */
export function readSwitch(values: PrefValues, key: string): boolean {
  return values[key] !== NOTIFY_PREF_FALSE;
}

/** 默认关的开关：只有 `"true"` 算开（如 `notify.push.channel_inbound`）。 */
export function readOptIn(values: PrefValues, key: string): boolean {
  return values[key] === NOTIFY_PREF_TRUE;
}

export function readPreview(values: PrefValues): NotifyPreviewLevel {
  const raw = values[NOTIFY_PREF_KEY.PREVIEW];
  return NOTIFY_PREVIEW_ORDER.find((level) => level === raw) ?? NOTIFY_PREVIEW.FULL;
}

function isClock(value: unknown): value is string {
  return typeof value === "string" && CLOCK_PATTERN.test(value);
}

export function parseDndSchedule(raw: string | undefined): DndSchedule {
  if (!raw) return DEFAULT_DND_SCHEDULE;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return DEFAULT_DND_SCHEDULE;
    const value = parsed as Record<string, unknown>;
    return {
      enabled: value.enabled === true,
      start: isClock(value.start) ? value.start : DND_DEFAULT_START,
      end: isClock(value.end) ? value.end : DND_DEFAULT_END,
    };
  } catch {
    return DEFAULT_DND_SCHEDULE;
  }
}

/** 暂停到的时间（毫秒）；没有或已过期返回 null。 */
export function readDndUntil(values: PrefValues, now: number): number | null {
  const until = Number(values[NOTIFY_PREF_KEY.DND_UNTIL]);
  return Number.isFinite(until) && until > now ? until : null;
}

/** 企业上限和用户设置里更严的那一档。 */
export function stricterPreview(
  user: NotifyPreviewLevel,
  cap: NotifyPreviewLevel | null,
): NotifyPreviewLevel {
  if (!cap) return user;
  return NOTIFY_PREVIEW_ORDER.indexOf(cap) > NOTIFY_PREVIEW_ORDER.indexOf(user) ? cap : user;
}

export function useNotifySwitch(key: string): boolean {
  return useUiPreferences((state) => readSwitch(state.values, key));
}

export function useNotifyOptIn(key: string): boolean {
  return useUiPreferences((state) => readOptIn(state.values, key));
}

export function useNotifyPreview(): NotifyPreviewLevel {
  return useUiPreferences((state) => readPreview(state.values));
}

export function useDndSchedule(): DndSchedule {
  const raw = useUiPreferences((state) => state.values[NOTIFY_PREF_KEY.DND_SCHEDULE]);
  return parseDndSchedule(raw);
}

/** 原始值订阅，到点由调用方按当前时间判断是否还在暂停中。 */
export function useDndUntilRaw(): string | undefined {
  return useUiPreferences((state) => state.values[NOTIFY_PREF_KEY.DND_UNTIL]);
}

export function setNotifySwitch(key: string, on: boolean): void {
  useUiPreferences.getState().set(key, on ? NOTIFY_PREF_TRUE : NOTIFY_PREF_FALSE);
}

export function setNotifyPreview(level: NotifyPreviewLevel): void {
  useUiPreferences.getState().set(NOTIFY_PREF_KEY.PREVIEW, level);
}

export function setDndSchedule(schedule: DndSchedule): void {
  useUiPreferences.getState().set(NOTIFY_PREF_KEY.DND_SCHEDULE, JSON.stringify(schedule));
}

export function setDndUntil(until: number | null): void {
  useUiPreferences
    .getState()
    .set(NOTIFY_PREF_KEY.DND_UNTIL, until === null ? NOTIFY_PREF_CLEARED : String(until));
}

/** 非 React 读取：总开关、待办主题、逾期每日提醒都开着时才算逾期汇总（N3）。 */
export function isOverdueDigestEnabled(): boolean {
  const { values } = useUiPreferences.getState();
  return (
    readSwitch(values, NOTIFY_PREF_KEY.ENABLED) &&
    readSwitch(values, topicPrefKey(NOTIFY_TOPIC.TODO)) &&
    readSwitch(values, NOTIFY_PREF_KEY.OVERDUE_DIGEST)
  );
}
