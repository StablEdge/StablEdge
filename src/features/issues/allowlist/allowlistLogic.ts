/**
 * 派发白名单的纯函数：同事标识比对、条目状态、剩余名额、到期时刻换算、失败原因分类。
 *
 * 宿主把 `userUuid` 归一成 32 位小写十六进制，而同事名册、派任务记录里的可能带连字符或大写，
 * 比对一律先经 {@link normalizeUserUuid}。
 */
import type { DispatchAllowlistEntry, DispatchAllowlistView } from "../../../generated/commands";
import { ERROR_CODE } from "../../../platform/errorCodes";
import { CommandError } from "../../../platform/invoke";
import {
  ALLOWLIST_ENTRY_STATUS,
  ALLOWLIST_ERROR_CODE,
  ALLOWLIST_FAILURE,
  EXPIRY_HOUR,
  EXPIRY_MINUTE,
  EXPIRY_SECOND,
  type AllowlistEntryStatus,
  type AllowlistFailure,
} from "./constants";

/** 去连字符、转小写（与宿主 `normalize_uuid` 同口径）。 */
export function normalizeUserUuid(raw: string): string {
  return raw.replace(/-/g, "").toLowerCase();
}

/** 名单里这位同事的那一条（含已到期、已离开企业的）；没有为 null。 */
export function findAllowlistEntry(
  view: DispatchAllowlistView | null,
  userUuid: string,
): DispatchAllowlistEntry | null {
  if (!view) return null;
  const wanted = normalizeUserUuid(userUuid);
  return view.entries.find((entry) => normalizeUserUuid(entry.userUuid) === wanted) ?? null;
}

/** 已离开企业优先于已到期：离开的续期也不会生效。 */
export function allowlistEntryStatus(entry: DispatchAllowlistEntry): AllowlistEntryStatus {
  if (!entry.active) return ALLOWLIST_ENTRY_STATUS.left;
  return entry.expired ? ALLOWLIST_ENTRY_STATUS.expired : ALLOWLIST_ENTRY_STATUS.valid;
}

/** 还能再加几位。已到期、已离开企业的仍占名额，移出后才空出来。 */
export function remainingAllowlistSlots(view: DispatchAllowlistView): number {
  return Math.max(0, view.maxActive - view.entries.length);
}

/** `from` 所在那一天往后 `plusDays` 个日历日的 23:59:59（本机时区）。按日历日加，跨夏令时不偏一小时。 */
function dayEnd(from: number, plusDays: number): number {
  const date = new Date(from);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + plusDays,
    EXPIRY_HOUR,
    EXPIRY_MINUTE,
    EXPIRY_SECOND,
  ).getTime();
}

/** 自己选了到期日：取 `day` 所在那一天（本机时区）的 23:59:59，毫秒。 */
export function endOfLocalDay(day: number): number {
  return dayEnd(day, 0);
}

/** 选了「N 天」：从 `now` 那天起第 `days` 天的 23:59:59，毫秒。 */
export function expiresAfterDays(days: number, now: number): number {
  return dayEnd(now, days);
}

const FAILURE_BY_CODE: Readonly<Partial<Record<string, AllowlistFailure>>> = {
  [ALLOWLIST_ERROR_CODE.expiresInvalid]: ALLOWLIST_FAILURE.expiresInvalid,
  [ALLOWLIST_ERROR_CODE.self]: ALLOWLIST_FAILURE.self,
  [ALLOWLIST_ERROR_CODE.notMember]: ALLOWLIST_FAILURE.notMember,
  [ALLOWLIST_ERROR_CODE.full]: ALLOWLIST_FAILURE.full,
  [ALLOWLIST_ERROR_CODE.ubUnavailable]: ALLOWLIST_FAILURE.offline,
  [ALLOWLIST_ERROR_CODE.ubRejected]: ALLOWLIST_FAILURE.rejected,
  [ERROR_CODE.VALIDATION_FAILED]: ALLOWLIST_FAILURE.invalidUser,
};

/** 把一次读写失败归成界面要区分的几种原因；认不出的（含未登录、不在企业）归 `unknown`。 */
export function allowlistFailureOf(error: unknown): AllowlistFailure {
  if (!CommandError.is(error)) return ALLOWLIST_FAILURE.unknown;
  return FAILURE_BY_CODE[error.code] ?? ALLOWLIST_FAILURE.unknown;
}

/** 原样再试一次有没有可能成功：以宿主给的 `retryable` 为准。 */
export function allowlistRetryable(error: unknown): boolean {
  return CommandError.is(error) && error.retryable;
}
