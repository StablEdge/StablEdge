/**
 * 对话定时的取值守卫：DTO 里 `target` / `permission_profile` 导出为 `string`，这里收窄；
 * 接下来几次与规则简述从 `unknown` 逐字段校验（确认卡解析见 `scheduleCard.ts`）。
 */
import type { RemotePermission, RuleSummary, ScheduleNextRun } from "../../generated/commands";
import {
  SCHEDULE_DEFAULT_PROFILE,
  SCHEDULE_PROFILES,
  SCHEDULE_TARGET,
  type ScheduleTarget,
} from "./constants";

type Json = Record<string, unknown>;

export function isRecord(value: unknown): value is Json {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isScheduleProfile(value: unknown): value is RemotePermission {
  return typeof value === "string" && (SCHEDULE_PROFILES as readonly string[]).includes(value);
}

/** 非法 / 缺省的权限档回落到只读（与 sidecar 非法值回落一致）。 */
export function scheduleProfileOf(value: unknown): RemotePermission {
  return isScheduleProfile(value) ? value : SCHEDULE_DEFAULT_PROFILE;
}

export function isScheduleTarget(value: unknown): value is ScheduleTarget {
  return value === SCHEDULE_TARGET.NEW_THREAD || value === SCHEDULE_TARGET.ORIGIN_THREAD;
}

export function scheduleTargetOf(value: unknown): ScheduleTarget {
  return isScheduleTarget(value) ? value : SCHEDULE_TARGET.ORIGIN_THREAD;
}

const NEXT_RUN_NUMBER_FIELDS = [
  "at_ms",
  "year",
  "month",
  "day",
  "weekday",
  "hour",
  "minute",
  "years_from_now",
] as const;

export function nextRunOf(value: unknown): ScheduleNextRun | null {
  if (!isRecord(value)) return null;
  if (!NEXT_RUN_NUMBER_FIELDS.every((field) => Number.isFinite(value[field]))) return null;
  if (typeof value.show_years_from_now !== "boolean") return null;
  return value as unknown as ScheduleNextRun;
}

export function ruleSummaryOf(value: unknown): RuleSummary | null {
  if (!isRecord(value) || typeof value.key !== "string") return null;
  const params: Record<string, string> = {};
  if (isRecord(value.params)) {
    for (const [name, param] of Object.entries(value.params)) {
      if (typeof param === "string") params[name] = param;
    }
  }
  return { key: value.key, params };
}
