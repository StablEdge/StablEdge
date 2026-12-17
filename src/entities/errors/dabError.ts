import {
  parseBudgetRequestConflictDetails,
  type BudgetRequestSummary,
} from "../quota/budgetRequest";
import { parseCents } from "../billing/money";
import { parseQuotaSnapshot, type QuotaSnapshot } from "../quota/desktopEntitlement";
import { DAB_ERROR_CODE } from "./dabErrorCodes";
import { LOCAL_ERROR_CODE } from "./localErrorCodes";
export {
  DAB_ERROR_CODE,
  isDabErrorCode,
  isKnownDabErrorCode,
  type DabErrorCode,
} from "./dabErrorCodes";

export interface DabErrorDetail {
  code: string;
  message: string;
  retryable: boolean | null;
  quota: QuotaSnapshot | null;
  /**
   * Sidecar/DAB 自己的 HTTP 状态码（区别于 `upstreamHttpStatus`）。
   *
   * SSE error 帧里带的是这个字段；HTTP 失败信封通常不带（状态码由响应本身携
   * 带）。流式 401 的分类依赖它，缺失时为 `null`。
   */
  status: number | null;
  upstreamService: string | null;
  upstreamHttpStatus: number | null;
  upstreamTraceId: string | null;
  upstreamRequestId: string | null;
  requestId: string | null;
  dabCode: string | null;
  attemptId: string | null;
  /**
   * DAB 用量结算 outbox 事件 ID。`USAGE_ACCOUNTING_UNAVAILABLE` 时随错误一起下发，
   * 客户端凭它轮询 `GET /usage-settlements/{event_uuid}` 确认结算是否已落地。
   */
  settlementEventUuid: string | null;
  /**
   * 网关 `upstream_error` 的**显式白名单**投影；其余任何键（供应商原文 / 请求正文 /
   * 凭据）一律不读。sidecar 侧同一白名单（`proxy/errors.py::_upstream_error_snapshot`）。
   */
  upstreamError: DabUpstreamErrorInfo | null;
  /**
   * 额度申请冲突明细（UB 400/6111 的 `data.details`，经 DAB 透传），只读白名单字段；
   * 没有明细或缺 `record_uuid` 时为 `null`。
   */
  requestConflict: BudgetRequestSummary | null;
  /**
   * 个人余额不足（`PERSONAL_BALANCE_INSUFFICIENT`）时的当前可用余额；其它错误或没给金额时为 `null`。
   * 可选：老代码里手写的错误对象不必补。
   */
  personalBalance?: PersonalBalanceInfo | null;
}

/** 余额不足时 DAB 给的余额（`available` = 现金 + 赠金，可能为负，即欠款）。 */
export interface PersonalBalanceInfo {
  currency: string;
  availableCents: number;
  /** 透支保护拦下时（Q-305）才有：本次预估费用和最多能欠的额度，两个都在且 ≥ 0 才算。 */
  overdraft?: PersonalOverdraftInfo;
}

export interface PersonalOverdraftInfo {
  estimatedCostCents: number;
  limitCents: number;
}

/** sidecar 转发时把余额字段放在这个键里；DAB 直接给的信封则平铺在 detail 里。 */
export const DAB_PERSONAL_BALANCE_FIELD = "personal_balance";
const MAX_CURRENCY_LENGTH = 8;

/**
 * 只读 currency / available（缺 available 时用 balance）；任一读不出就当没有。
 * 透支保护的 `estimated_cost` / `overdraft_limit` 只在两个都读得出且不为负时带上。
 */
export function parsePersonalBalance(value: unknown): PersonalBalanceInfo | null {
  const record = asRecord(value);
  if (!record) return null;
  const currency = boundedString(record.currency, MAX_CURRENCY_LENGTH);
  const availableCents = parseCents(record.available) ?? parseCents(record.balance);
  if (!currency || availableCents === null) return null;
  const estimatedCostCents = parseCents(record.estimated_cost);
  const limitCents = parseCents(record.overdraft_limit);
  const overdraft =
    estimatedCostCents !== null && limitCents !== null && estimatedCostCents >= 0 && limitCents >= 0
      ? { estimatedCostCents, limitCents }
      : null;
  return overdraft ? { currency, availableCents, overdraft } : { currency, availableCents };
}

/**
 * DAB 失败信封 `detail` 里放 UB `data.details` 的键。
 * DAB 3ee6807 起透传为 `{"detail":{"code","message","details"}}`（6111 带申请记录）。
 */
export const DAB_ERROR_DETAILS_FIELD = "details";

/**
 * 网关三类错误随 `upstream_error` 下发的可操作信息：
 * - `CONTEXT_TIER_LIMIT_EXCEEDED`：`estimatedTokens` / `contextWindowTokens`，一次性压缩量 = 差值 + 余量；
 * - `INVALID_TOOL_HISTORY`：`violationCount` / `violations[].messageIndex`，定位破损位置；
 * - `IDEMPOTENCY_STREAM_NOT_REPLAYABLE`：`originalErrorCode`，日志记录原始尝试为何结束。
 */
export interface DabUpstreamErrorInfo {
  estimatedTokens: number | null;
  contextWindowTokens: number | null;
  violationCount: number | null;
  violations: ReadonlyArray<{ messageIndex: number }> | null;
  originalErrorCode: string | null;
}

type UnknownRecord = Record<string, unknown>;

const MAX_CODE_LENGTH = 128;
const MAX_MESSAGE_LENGTH = 1_000;
const MAX_ID_LENGTH = 256;
const MAX_SERVICE_LENGTH = 64;
const MAX_UPSTREAM_VIOLATIONS = 20;
const SAFE_CODE_PATTERN = /^[A-Za-z0-9._:-]{1,100}$/;

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function boundedString(value: unknown, limit: number): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().replace(/\s+/g, " ");
  return normalized ? normalized.slice(0, limit) : null;
}

function boundedStatus(value: unknown): number | null {
  const status = typeof value === "number" ? value : Number(value);
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
}

function safeInteger(value: unknown): number | null {
  if (typeof value === "boolean") return null;
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^-?\d+$/.test(value.trim())
        ? Number(value)
        : Number.NaN;
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/**
 * wire code：字符串原样（收敛空白），整数转字符串。UB 业务码是数字（如 6106 / 6111），
 * DAB 代理时原样下发；丢掉就会落到通用「请求未能完成」（0044）。
 */
function wireCode(value: unknown): string | null {
  if (typeof value === "number") return Number.isSafeInteger(value) ? String(value) : null;
  return boundedString(value, MAX_CODE_LENGTH);
}

function safeCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return SAFE_CODE_PATTERN.test(trimmed) ? trimmed : null;
}

/** `upstream_error` 只读显式白名单键；空投影返回 `null`，调用方据此判断"没有可操作信息"。 */
export function parseDabUpstreamError(value: unknown): DabUpstreamErrorInfo | null {
  const record = asRecord(value);
  if (!record) return null;
  let violations: Array<{ messageIndex: number }> | null = null;
  if (Array.isArray(record.violations)) {
    const collected: Array<{ messageIndex: number }> = [];
    for (const item of record.violations.slice(0, MAX_UPSTREAM_VIOLATIONS)) {
      const messageIndex = safeInteger(asRecord(item)?.message_index);
      if (messageIndex !== null) collected.push({ messageIndex });
    }
    violations = collected.length ? collected : null;
  }
  const info: DabUpstreamErrorInfo = {
    estimatedTokens: safeInteger(record.estimated_tokens),
    contextWindowTokens: safeInteger(record.context_window_tokens),
    violationCount: safeInteger(record.violation_count),
    violations,
    originalErrorCode: safeCode(record.original_error_code),
  };
  return Object.values(info).some((field) => field !== null) ? info : null;
}

function parseDetail(record: UnknownRecord): DabErrorDetail | null {
  const code = wireCode(record.code) ?? "";
  const message =
    boundedString(record.message, MAX_MESSAGE_LENGTH) ??
    boundedString(record.error, MAX_MESSAGE_LENGTH) ??
    code;
  if (!code && !message) return null;
  return {
    code,
    message,
    retryable: typeof record.retryable === "boolean" ? record.retryable : null,
    quota: parseQuotaSnapshot(record.quota),
    status: boundedStatus(record.status),
    upstreamService: boundedString(record.upstream_service, MAX_SERVICE_LENGTH),
    upstreamHttpStatus: boundedStatus(record.upstream_http_status),
    upstreamTraceId: boundedString(record.upstream_trace_id, MAX_ID_LENGTH),
    upstreamRequestId: boundedString(record.upstream_request_id, MAX_ID_LENGTH),
    requestId: boundedString(record.request_id, MAX_ID_LENGTH),
    dabCode: boundedString(record.dab_code, MAX_CODE_LENGTH),
    attemptId: boundedString(record.attempt_id, MAX_ID_LENGTH),
    settlementEventUuid: boundedString(record.settlement_event_uuid, MAX_ID_LENGTH),
    upstreamError: parseDabUpstreamError(record.upstream_error),
    requestConflict: parseBudgetRequestConflictDetails(record[DAB_ERROR_DETAILS_FIELD]),
    // 只在余额不足时读，平铺的 currency / available 不当作其它错误的字段。
    personalBalance:
      code === DAB_ERROR_CODE.PERSONAL_BALANCE_INSUFFICIENT
        ? (parsePersonalBalance(record[DAB_PERSONAL_BALANCE_FIELD]) ?? parsePersonalBalance(record))
        : null,
  };
}

/** FastAPI 参数校验失败的文案兜底（不展示校验数组里的字段路径 / 输入值）。 */
const REQUEST_VALIDATION_MESSAGE = "request validation failed";

export function parseDabDetailEnvelope(body: unknown): DabErrorDetail | null {
  const record = asRecord(body);
  if (!record) return null;
  const detail = record.detail;
  if (typeof detail === "string" && detail.trim()) {
    return createDabErrorDetail("", detail);
  }
  // FastAPI 422：`{detail: [{loc, msg, type, input}, ...]}`，一律收成本地码，不透出数组内容。
  if (Array.isArray(detail)) {
    return createDabErrorDetail(
      LOCAL_ERROR_CODE.REQUEST_VALIDATION_FAILED,
      REQUEST_VALIDATION_MESSAGE,
    );
  }
  const nested = asRecord(detail);
  return nested ? parseDetail(nested) : null;
}

export function parseDabSseError(event: unknown): DabErrorDetail | null {
  const record = asRecord(event);
  if (!record || record.type !== "error") return null;
  return parseDetail(record);
}

export function createDabErrorDetail(
  code: string,
  message: string,
  overrides: Partial<DabErrorDetail> = {},
): DabErrorDetail {
  return {
    code: boundedString(code, MAX_CODE_LENGTH) ?? "",
    message: boundedString(message, MAX_MESSAGE_LENGTH) ?? "",
    retryable: null,
    quota: null,
    status: null,
    upstreamService: null,
    upstreamHttpStatus: null,
    upstreamTraceId: null,
    upstreamRequestId: null,
    requestId: null,
    dabCode: null,
    attemptId: null,
    settlementEventUuid: null,
    upstreamError: null,
    requestConflict: null,
    personalBalance: null,
    ...overrides,
  };
}

export class DabHttpError extends Error {
  readonly httpStatus: number;
  readonly detail: DabErrorDetail;

  constructor(
    httpStatus: number,
    detail: Pick<DabErrorDetail, "code" | "message" | "quota"> & Partial<DabErrorDetail>,
  ) {
    const normalized = createDabErrorDetail(detail.code, detail.message, detail);
    super(normalized.message || `HTTP ${httpStatus}`);
    this.name = "DabHttpError";
    this.httpStatus = httpStatus;
    this.detail = normalized;
  }

  get code(): string {
    return this.detail.code;
  }

  get retryable(): boolean | null {
    return this.detail.retryable;
  }

  get quota(): QuotaSnapshot | null {
    return this.detail.quota;
  }
}
