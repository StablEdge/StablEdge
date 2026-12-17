/**
 * `schedule_create` 确认卡的元数据（sidecar `schedule_card.py` 的 `ScheduleCard`，card_version=1），
 * 就是确认事件的 `tool_input`。从 `unknown` 逐字段校验：版本对不上、或标题 / 要做的事 / 规则简述 /
 * 接下来几次缺失时返回 null，由通用审批卡兜底；其余字段缺失或越界时取保守缺省。
 *
 * `label`、`*_notice` 是 sidecar 给的 zh-CN 兜底文案，界面优先用结构化字段配 i18n（见 `scheduleCardText.ts`）。
 */
import type { RemotePermission, RuleSummary, ScheduleNextRun } from "../../generated/commands";
import {
  SCHEDULE_CARD_VERSION,
  SCHEDULE_EDIT_FIELD,
  SCHEDULE_PREVIEW_RUNS,
  SCHEDULE_PROFILES,
  SCHEDULE_TARGET,
  type ScheduleEditField,
  type ScheduleTarget,
} from "./constants";
import {
  isRecord,
  isScheduleProfile,
  isScheduleTarget,
  nextRunOf,
  ruleSummaryOf,
  scheduleProfileOf,
  scheduleTargetOf,
} from "./scheduleGuards";

/** 接下来一次：宿主按定时项时区算好的年月日、ISO 星期、时分，外加 sidecar 的兜底 `label`。 */
export type ScheduleCardRun = ScheduleNextRun & { label: string };

/** 无人值守时不会自动执行的操作；`allowed_profile` 非空表示在这一档下照常执行。 */
export interface ScheduleHardException {
  kind: string;
  allowed_profile: RemotePermission | "";
}

export interface ScheduleCard {
  card_version: typeof SCHEDULE_CARD_VERSION;
  action_name: string;
  title: string;
  prompt: string;
  timezone: string;
  rule_summary: RuleSummary;
  recurring: boolean;
  next_runs: ScheduleCardRun[];
  target: ScheduleTarget;
  target_options: ScheduleTarget[];
  permission_profile: RemotePermission;
  permission_profile_suggested: boolean;
  permission_profile_options: RemotePermission[];
  editable_fields: ScheduleEditField[];
  hard_exceptions: ScheduleHardException[];
  hard_exception_notice: string;
  keep_running_notice: string;
  /** 错过多少天内补跑；缺失时为 null（文案退回 `keep_running_notice`）。 */
  missed_max_age_days: number | null;
  high_frequency: boolean;
  runs_per_day: number | null;
  frequency_notice: string;
}

const ALL_TARGETS: ScheduleTarget[] = [SCHEDULE_TARGET.ORIGIN_THREAD, SCHEDULE_TARGET.NEW_THREAD];
const EDIT_FIELDS: readonly string[] = Object.values(SCHEDULE_EDIT_FIELD);

const textOf = (value: unknown): string => (typeof value === "string" ? value : "");
const finiteOf = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** 取数组里通过守卫的项；不是数组、或一项都没通过时用缺省值。 */
function listOf<T>(value: unknown, guard: (item: unknown) => item is T, fallback: T[]): T[] {
  const items = Array.isArray(value) ? value.filter(guard) : [];
  return items.length > 0 ? items : fallback;
}

function isEditField(value: unknown): value is ScheduleEditField {
  return typeof value === "string" && EDIT_FIELDS.includes(value);
}

function cardRunOf(value: unknown): ScheduleCardRun | null {
  const run = nextRunOf(value);
  if (!run || !isRecord(value)) return null;
  return { ...run, label: textOf(value.label) };
}

function hardExceptionOf(value: unknown): ScheduleHardException | null {
  if (!isRecord(value) || typeof value.kind !== "string" || !value.kind) return null;
  const allowed = value.allowed_profile;
  return { kind: value.kind, allowed_profile: isScheduleProfile(allowed) ? allowed : "" };
}

function hardExceptionsOf(value: unknown): ScheduleHardException[] {
  if (!Array.isArray(value)) return [];
  return value.map(hardExceptionOf).filter((item) => item !== null);
}

export function scheduleCardOf(toolInput: unknown): ScheduleCard | null {
  if (!isRecord(toolInput) || toolInput.card_version !== SCHEDULE_CARD_VERSION) return null;
  const { title, prompt } = toolInput;
  if (typeof title !== "string" || typeof prompt !== "string") return null;
  const ruleSummary = ruleSummaryOf(toolInput.rule_summary);
  if (!ruleSummary || !Array.isArray(toolInput.next_runs)) return null;
  const nextRuns = toolInput.next_runs.slice(0, SCHEDULE_PREVIEW_RUNS).map(cardRunOf);
  if (nextRuns.length === 0 || nextRuns.some((run) => run === null)) return null;
  return {
    card_version: SCHEDULE_CARD_VERSION,
    action_name: textOf(toolInput.action_name),
    title,
    prompt,
    timezone: textOf(toolInput.timezone),
    rule_summary: ruleSummary,
    recurring: toolInput.recurring === true,
    next_runs: nextRuns.filter((run) => run !== null),
    target: scheduleTargetOf(toolInput.target),
    target_options: listOf(toolInput.target_options, isScheduleTarget, ALL_TARGETS),
    permission_profile: scheduleProfileOf(toolInput.permission_profile),
    permission_profile_suggested: toolInput.permission_profile_suggested === true,
    permission_profile_options: listOf(toolInput.permission_profile_options, isScheduleProfile, [
      ...SCHEDULE_PROFILES,
    ]),
    editable_fields: Array.isArray(toolInput.editable_fields)
      ? toolInput.editable_fields.filter(isEditField)
      : [],
    hard_exceptions: hardExceptionsOf(toolInput.hard_exceptions),
    hard_exception_notice: textOf(toolInput.hard_exception_notice),
    keep_running_notice: textOf(toolInput.keep_running_notice),
    missed_max_age_days: finiteOf(toolInput.missed_max_age_days),
    high_frequency: toolInput.high_frequency === true,
    runs_per_day: finiteOf(toolInput.runs_per_day),
    frequency_notice: textOf(toolInput.frequency_notice),
  };
}
