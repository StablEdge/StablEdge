/**
 * 确认卡上的提示文案：一律用结构化字段配 i18n（`chat` namespace），sidecar 的 zh-CN `*_notice`
 * 只在结构化字段缺失时兜底，免得英文界面冒出中文。
 */
import type { RemotePermission } from "../../generated/commands";
import { SCHEDULE_TARGET, type ScheduleTarget } from "./constants";
import {
  HARD_EXCEPTION_I18N_NS,
  hardExceptionKey,
  hardExceptionKindLabel,
  isKnownHardExceptionKind,
} from "./hardExceptionText";
import type { ScheduleCard, ScheduleHardException } from "./scheduleCard";

type Translate = (key: string, options?: Record<string, unknown>) => string;

export const PROFILE_LABEL_KEY: Record<RemotePermission, string> = {
  "read-only": "thread_schedule.profile.readOnly",
  "workspace-write": "thread_schedule.profile.workspaceWrite",
  full: "thread_schedule.profile.full",
};

/** 宿主给的档位字符串对应的文案键；不认识的档位返回 null（不显示，免得写错档）。 */
export function profileLabelKeyOf(value: string): string | null {
  return Object.hasOwn(PROFILE_LABEL_KEY, value)
    ? PROFILE_LABEL_KEY[value as RemotePermission]
    : null;
}

/** 权限下拉里每档下面的一句短说明。 */
export const PROFILE_DESC_KEY: Record<RemotePermission, string> = {
  "read-only": "thread_schedule.profile.readOnlyDesc",
  "workspace-write": "thread_schedule.profile.workspaceWriteDesc",
  full: "thread_schedule.profile.fullDesc",
};

/** 去处：所有显示定时任务的地方统一叫「本对话 / 每次新开对话」（用户 12-01 定）。 */
export const TARGET_LABEL_KEY: Record<ScheduleTarget, string> = {
  [SCHEDULE_TARGET.ORIGIN_THREAD]: "thread_schedule.target.origin",
  [SCHEDULE_TARGET.NEW_THREAD]: "thread_schedule.target.new",
};

/** 档位在「在 X 档以外时」这类条件句里的叫法（键名后缀）。 */
const PROFILE_KEY_SUFFIX: Record<RemotePermission, string> = {
  "read-only": "readOnly",
  "workspace-write": "workspaceWrite",
  full: "full",
};

/** 「非 X 档时…」变体的键名中缀：`<kind 的 key>.unless.<档位后缀>`。 */
const UNLESS_PROFILE_INFIX = ".unless.";

/**
 * 一条硬例外：文案与任务中心共用 `hardExceptionKindLabel`；`allowed_profile` 非空时用「非 X 档时…」
 * 那一条（如 memory_write 在完全档照常写，文案是「非完全档时写长期记忆」）；未知 kind 显示「其他」。
 */
export function hardExceptionLabel(t: Translate, item: ScheduleHardException): string {
  const plain = hardExceptionKindLabel(t, item.kind);
  if (!item.allowed_profile || !isKnownHardExceptionKind(item.kind)) return plain;
  const suffix = PROFILE_KEY_SUFFIX[item.allowed_profile];
  return t(`${hardExceptionKey(item.kind)}${UNLESS_PROFILE_INFIX}${suffix}`, {
    ns: HARD_EXCEPTION_I18N_NS,
    defaultValue: plain,
  });
}

/** 硬例外条目；sidecar 没给结构化列表时退回它的提示原文（可能为空）。 */
export function hardExceptionLines(t: Translate, card: ScheduleCard): string[] {
  if (card.hard_exceptions.length > 0) {
    return card.hard_exceptions.map((item) => hardExceptionLabel(t, item));
  }
  return card.hard_exception_notice ? [card.hard_exception_notice] : [];
}

/** 「应用需保持运行；错过的在 N 天内补跑一次」。 */
export function keepRunningText(t: Translate, card: ScheduleCard): string {
  if (card.missed_max_age_days !== null) {
    return t("thread_schedule.confirm.keepRunning", { count: card.missed_max_age_days });
  }
  return card.keep_running_notice || t("thread_schedule.confirm.keepRunningFallback");
}

/** 高频提示「每天约跑 N 次」；不高频时为 null。 */
export function frequencyText(t: Translate, card: ScheduleCard): string | null {
  if (!card.high_frequency) return null;
  if (card.runs_per_day !== null) {
    return t("thread_schedule.confirm.highFrequency", { count: card.runs_per_day });
  }
  return card.frequency_notice || null;
}
