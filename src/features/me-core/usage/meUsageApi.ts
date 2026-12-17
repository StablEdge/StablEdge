import { meConfigRequest } from "../meCoreApi";

/** MH 用量汇总（`GET /v1/usage/summary`），宿主代理已放行 `/v1/usage/*`。 */
export const ME_USAGE_ROUTE = {
  SUMMARY: "/v1/usage/summary",
  STATUS: "/v1/config/status",
} as const;

const GROUP_BY_DAY = "day";
/** 按天 × 模型（MH 稳定契约，12-14 确认）：`key = {day, model}`，model 是写入时的 model_id。 */
const GROUP_BY_DAY_MODEL = "day,model";

/** 一笔金额：币种原样，金额是十进制字符串（不按浮点累加）。 */
export interface MeUsageAmount {
  currency: string;
  amount: string;
}

/**
 * `group_by=day` 的一组（MH `usage_store._aggregate`）。`calls` 含失败调用，`errors` 是其中失败的；
 * `unpriced_calls` 只算成功调用。`total_tokens` 是 e60fef5 新加的，旧 wheel 没有时按输入 + 输出估。
 */
export interface MeUsageGroup {
  key: { day?: string | null; model?: string | null };
  calls: number;
  errors: number;
  unpriced_calls: number;
  total_tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  /** Q-555（MH 6024a0c）：这一组里报了缓存字段的调用数；旧 wheel 没有时按 0，命中率显示「—」。 */
  cache_reported_calls?: number;
  /** Q-555：命中率的分母，只算报了缓存字段的调用的 total − output。 */
  cache_basis_tokens?: number;
  /** Q-555（MH fc54170）：命中率的分子，只算报了缓存字段的调用的缓存读；条件和分母相同。 */
  cache_read_reported_tokens?: number;
  /** Q-555：按模型分组时，查询范围里最近一次写入时记下的模型显示名（删掉的模型也有）。 */
  display_name?: string | null;
  amounts?: MeUsageAmount[];
}

interface SummaryBody {
  groups?: MeUsageGroup[];
}

/** 本机 IANA 时区；取不到时 MH 按 UTC 分天。 */
export function localTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/** 本地某天 0 点，带那一刻的时区偏移，如 `2026-12-14T00:00:00+08:00`。 */
export function localMidnightIso(date: Date): string {
  const pad = (value: number) => String(Math.abs(value)).padStart(2, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day}T00:00:00${sign}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`;
}

async function fetchUsage(from: Date, groupBy: string, purpose?: string): Promise<MeUsageGroup[]> {
  const query: Record<string, string> = {
    from: localMidnightIso(from),
    group_by: groupBy,
    tz: localTimeZone(),
  };
  if (purpose) query.purpose = purpose;
  const body = await meConfigRequest<SummaryBody>("GET", ME_USAGE_ROUTE.SUMMARY, { query });
  return body?.groups ?? [];
}

/** 从 `from`（本地 0 点）到现在，按本地日期分组。 */
export function fetchUsageDays(from: Date): Promise<MeUsageGroup[]> {
  return fetchUsage(from, GROUP_BY_DAY);
}

/** 同上，按本地日期 × 模型分组；没有调用的「天 × 模型」不返回。给了 `purpose` 就只算这个用途（MH 用量过滤）。 */
export function fetchUsageDayModels(from: Date, purpose?: string): Promise<MeUsageGroup[]> {
  return fetchUsage(from, GROUP_BY_DAY_MODEL, purpose);
}

/**
 * 用量保留天数（`server.usage_retention_days`）。要等 MH 在配置状态里带出 `server`；
 * 读不到时返回 null，图上不画保留期外的空位（MH 默认保留 365 天，正好盖住整张图）。
 */
export async function fetchUsageRetentionDays(): Promise<number | null> {
  const body = await meConfigRequest<{ server?: { usage_retention_days?: unknown } }>(
    "GET",
    ME_USAGE_ROUTE.STATUS,
  );
  const value = body?.server?.usage_retention_days;
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}
