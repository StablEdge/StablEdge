/**
 * 派发白名单期限的纯函数：名单里一条还剩多久、自己选的到期日换成到期时刻、期限单选换成到期时刻、
 * 候选同事的筛选。
 * 到期时刻的口径（到期日本机 23:59:59）在 `allowlistLogic`。
 */
import { namesMatch } from "../../../entities/person";
import type { DispatchAllowlistEntry } from "../../../generated/commands";
import type { ColleaguePick } from "../assigneeValue";
import { dateInputValue, dueAtFromDateInput } from "../assignee/dueOptions";
import {
  allowlistEntryStatus,
  endOfLocalDay,
  expiresAfterDays,
  normalizeUserUuid,
} from "./allowlistLogic";
import {
  ALLOWLIST_CUSTOM_MIN_DAYS_AHEAD,
  ALLOWLIST_ENTRY_STATUS,
  ALLOWLIST_REMAINING,
  ALLOWLIST_TERM_CHOICE,
  MS_PER_DAY,
  type AllowlistTermChoice,
} from "./constants";

export type RemainingTerm =
  | { kind: typeof ALLOWLIST_REMAINING.forever }
  | { kind: typeof ALLOWLIST_REMAINING.days; days: number }
  | { kind: typeof ALLOWLIST_REMAINING.today }
  | { kind: typeof ALLOWLIST_REMAINING.expired }
  | { kind: typeof ALLOWLIST_REMAINING.gone };

function localDayStart(ms: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * 名单里这一条还剩多久。是否已到期以宿主给的 `expired` 为准（宿主按修正后的时钟判），
 * 这里只算未到期的还剩几个日历日；四舍五入是为了跨夏令时那天不差一天。
 */
export function remainingTerm(entry: DispatchAllowlistEntry, now: number): RemainingTerm {
  const status = allowlistEntryStatus(entry);
  if (status === ALLOWLIST_ENTRY_STATUS.left) return { kind: ALLOWLIST_REMAINING.gone };
  if (status === ALLOWLIST_ENTRY_STATUS.expired) return { kind: ALLOWLIST_REMAINING.expired };
  if (entry.expiresAt === null) return { kind: ALLOWLIST_REMAINING.forever };
  const days = Math.round((localDayStart(entry.expiresAt) - localDayStart(now)) / MS_PER_DAY);
  return days > 0 ? { kind: ALLOWLIST_REMAINING.days, days } : { kind: ALLOWLIST_REMAINING.today };
}

/** 自己选到期日时，日期框最早能选的那一天（`<input type="date">` 的 `min`）。 */
export function customMinDate(now: number): string {
  return dateInputValue(expiresAfterDays(ALLOWLIST_CUSTOM_MIN_DAYS_AHEAD, now));
}

/** 日期框的值 → 到期时刻；格式不对或早于最早可选的那一天时为 null。 */
export function customExpiresAt(value: string, now: number): number | null {
  const day = dueAtFromDateInput(value);
  if (day === null) return null;
  const expiresAt = endOfLocalDay(day);
  return expiresAt >= expiresAfterDays(ALLOWLIST_CUSTOM_MIN_DAYS_AHEAD, now) ? expiresAt : null;
}

/**
 * 期限单选选定的一项 → 到期时刻，不限期为 null。选了自己选日期但还没填、或填的日期不合要求时为
 * undefined：这时还不能加入。
 */
export function termChoiceExpiresAt(
  choice: AllowlistTermChoice,
  customDate: string,
  now: number,
): number | null | undefined {
  if (choice === ALLOWLIST_TERM_CHOICE.forever) return null;
  if (choice === ALLOWLIST_TERM_CHOICE.custom) return customExpiresAt(customDate, now) ?? undefined;
  return expiresAfterDays(choice, now);
}

/**
 * 「添加同事」里要列出的人：去掉已在名单里的（含已到期、已离开企业的，它们在名单上续期或移出）。
 * `remote` 为 true 表示 `items` 已经是后端按关键词搜出来的，不再本地过滤；否则显示名和三种名字
 * 任意一个命中即可（Q-315）。
 */
export function allowlistCandidates(
  items: readonly ColleaguePick[],
  listed: ReadonlySet<string>,
  query: string,
  remote: boolean,
): ColleaguePick[] {
  return items.filter(
    (item) =>
      !listed.has(normalizeUserUuid(item.userUuid)) &&
      (remote || namesMatch([item.display, ...(item.searchNames ?? [])], query)),
  );
}
