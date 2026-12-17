import type { DabErrorDecision, DabErrorDetail } from "../../../entities/errors";

/**
 * 「复制详情」逐行输出的键，顺序即输出顺序。错误条的结构化报告（`ErrorReport`）、宿主
 * `thread_error_notice.report_json` 与 conversation status 的 `error` 都只用这套键。
 */
export const ERROR_REPORT_KEYS = [
  "time",
  "app",
  "product",
  "channel",
  "os",
  "arch",
  "platform",
  "thread",
  "stream",
  "model",
  "responded_model",
  "fallback_models",
  "code",
  "known",
  "message",
  "status",
  "retryable",
  "request_id",
  "attempt_id",
  "dab_code",
  "upstream_service",
  "upstream_http_status",
  "upstream_trace_id",
  "upstream_request_id",
  "settlement_event_uuid",
  "upstream_error",
] as const;

export type ErrorReportKey = (typeof ERROR_REPORT_KEYS)[number];
export type ErrorReportValue = string | number | boolean;
/** 只含有值的行；空串 / null / undefined 的行不出现，与复制文本一致。 */
export type ErrorReport = Partial<Record<ErrorReportKey, ErrorReportValue>>;

export interface ErrorReportContext {
  threadId: string | null;
  modelKey?: string;
  /** 这一轮发生过兜底切换时，最后在用的模型（见 `turnFailoverSummary`）。 */
  respondedModel?: string;
  /** 这一轮依次试过的模型（含发起时的模型），没切换过为空。 */
  fallbackModels?: readonly string[];
  appVersion?: string;
  platform?: string;
  /** 产品名（正式版 / 内部版等 flavor）。 */
  product?: string;
  /** 构建渠道（release / dev 等）。 */
  channel?: string;
  /** 系统名称 + 版本号，如 `Windows 11 10.0.22631.4317`。 */
  os?: string;
  /** CPU 架构。 */
  arch?: string;
}

/** 建条时可能还拿不到、之后补齐的应用 / 环境字段。 */
export type ErrorReportAppFields = Pick<
  ErrorReportContext,
  "appVersion" | "platform" | "product" | "channel" | "os" | "arch"
>;

export interface ErrorReportSource {
  detail: DabErrorDetail;
  decision: Pick<DabErrorDecision, "known">;
  streamId: string;
  createdAt: number;
}

const ROW_SEPARATOR = "\n";
const KEY_VALUE_SEPARATOR = ": ";
/** `fallback_models` 一行里多个模型之间的分隔。 */
export const FALLBACK_MODELS_SEPARATOR = " -> ";

function isPresent(value: unknown): boolean {
  return value !== null && value !== undefined && value !== "";
}

function toReportValue(value: unknown): ErrorReportValue {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  return String(value);
}

/**
 * 错误条的诊断字段：只取 `DabErrorDetail` 已做过白名单与截断的字段，不含对话内容与凭据。
 */
export function buildErrorReport(
  source: ErrorReportSource,
  context: ErrorReportContext,
): ErrorReport {
  const { detail, decision } = source;
  const values: Record<ErrorReportKey, unknown> = {
    time: new Date(source.createdAt).toISOString(),
    app: context.appVersion,
    product: context.product,
    channel: context.channel,
    os: context.os,
    arch: context.arch,
    platform: context.platform,
    thread: context.threadId,
    stream: source.streamId,
    model: context.modelKey,
    responded_model: context.respondedModel,
    fallback_models: context.fallbackModels?.length
      ? context.fallbackModels.join(FALLBACK_MODELS_SEPARATOR)
      : null,
    code: detail.code,
    known: decision.known,
    message: detail.message,
    status: detail.status,
    retryable: detail.retryable,
    request_id: detail.requestId,
    attempt_id: detail.attemptId,
    dab_code: detail.dabCode,
    upstream_service: detail.upstreamService,
    upstream_http_status: detail.upstreamHttpStatus,
    upstream_trace_id: detail.upstreamTraceId,
    upstream_request_id: detail.upstreamRequestId,
    settlement_event_uuid: detail.settlementEventUuid,
    upstream_error: detail.upstreamError ? JSON.stringify(detail.upstreamError) : null,
  };
  const report: ErrorReport = {};
  for (const key of ERROR_REPORT_KEYS) {
    if (isPresent(values[key])) report[key] = toReportValue(values[key]);
  }
  return report;
}

/** 补上建条时还拿不到的应用版本 / 渠道 / 系统 / 架构 / 平台；已有的值不覆盖，键序保持规范顺序。 */
export function completeErrorReport(
  report: ErrorReport,
  context: ErrorReportAppFields,
): ErrorReport {
  const merged: Record<string, unknown> = {
    app: context.appVersion,
    product: context.product,
    channel: context.channel,
    os: context.os,
    arch: context.arch,
    platform: context.platform,
    ...report,
  };
  const completed: ErrorReport = {};
  for (const key of ERROR_REPORT_KEYS) {
    if (isPresent(merged[key])) completed[key] = toReportValue(merged[key]);
  }
  return completed;
}

/** 报告里 `fallback_models` 一行还原成模型列表（没有时为空）。 */
export function reportFallbackModels(report: ErrorReport | undefined): string[] {
  const raw = report?.fallback_models;
  if (typeof raw !== "string" || !raw) return [];
  return raw.split(FALLBACK_MODELS_SEPARATOR).filter(Boolean);
}

/** 「复制详情」/ 下载文件的正文：`key: value` 逐行。 */
export function formatErrorReportText(report: ErrorReport): string {
  return ERROR_REPORT_KEYS.filter((key) => isPresent(report[key]))
    .map((key) => `${key}${KEY_VALUE_SEPARATOR}${String(report[key])}`)
    .join(ROW_SEPARATOR);
}

/** 没有结构化报告的旧错误条：现场按上下文拼出同一套行。 */
export function formatErrorReport(source: ErrorReportSource, context: ErrorReportContext): string {
  return formatErrorReportText(buildErrorReport(source, context));
}

export function errorReportFileName(source: Pick<ErrorReportSource, "createdAt">): string {
  const stamp = new Date(source.createdAt).toISOString().replace(/[:.]/g, "-");
  return `stabledge-error-${stamp}.txt`;
}
