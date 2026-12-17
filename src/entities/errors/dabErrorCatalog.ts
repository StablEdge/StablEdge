import { DAB_ERROR_CODE, type DabErrorCode } from "./dabErrorCodes";
import { DAB_ACCOUNT_GATE_ERROR_CATALOG } from "./dabAccountGateErrorCatalog";
import { DAB_SKILL_ERROR_CATALOG } from "./dabSkillErrorCatalog";
import type { DabErrorDefinition } from "./errorPolicyTypes";

const define = <T extends Record<DabErrorCode, DabErrorDefinition>>(catalog: T) => catalog;

/**
 * DAB wire code → 错误条策略。`pausesQueue` 的口径见 `errorPolicyTypes.ts`：
 * 原样再发下一条大概率还会失败（凭据 / 额度 / 模型 / 外部依赖仍不可用 / 历史已破损）就暂停，
 * 只影响本次请求、下一条独立请求不受影响的才放行，避免一次故障把整条队列连续耗成失败。
 */
export const DAB_ERROR_CATALOG = define({
  [DAB_ERROR_CODE.MODEL_NOT_ASSIGNED]: {
    textKey: "errors.codes.modelNotAssigned",
    retryMode: "none",
    actions: ["refresh_models", "dismiss"],
    refreshModels: true,
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.DESKTOP_PRODUCT_DISABLED]: {
    textKey: "errors.codes.desktopProductDisabled",
    retryMode: "none",
    actions: ["dismiss"],
    blockInference: true,
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.QUOTA_EXHAUSTED]: {
    textKey: "errors.codes.quotaExhausted",
    retryMode: "none",
    actions: ["dismiss"],
    blockInference: true,
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.ENTERPRISE_CONTEXT_UNAVAILABLE]: {
    textKey: "errors.codes.enterpriseContextUnavailable",
    retryMode: "none",
    actions: ["dismiss"],
    blockInference: true,
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.MODEL_POLICY_UNAVAILABLE]: {
    textKey: "errors.codes.modelPolicyUnavailable",
    retryMode: "bounded",
    actions: ["retry", "dismiss"],
    blockInference: true,
    pausesQueue: true,
  },
  // 限流 / 过载需要退避，紧接着发下一条只会再撞一次。
  [DAB_ERROR_CODE.PROVIDER_RATE_LIMITED]: {
    textKey: "errors.codes.providerRateLimited",
    retryMode: "backoff",
    actions: ["retry", "dismiss"],
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.PROVIDER_CALL_FAILED]: {
    textKey: "errors.codes.providerCallFailed",
    retryMode: "bounded",
    actions: ["retry", "dismiss"],
    pausesQueue: false,
  },
  [DAB_ERROR_CODE.PROVIDER_RESPONSE_INCOMPLETE]: {
    textKey: "errors.codes.providerResponseIncomplete",
    // 网关语义 retryable=false：保留手动重试按钮，但不自动重试。
    retryMode: "none",
    actions: ["retry", "dismiss"],
    pausesQueue: false,
  },
  [DAB_ERROR_CODE.PROVIDER_KEY_UNAVAILABLE]: {
    textKey: "errors.codes.providerKeyUnavailable",
    retryMode: "bounded",
    actions: ["retry", "dismiss"],
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.PROVIDER_AUTH_FAILED]: {
    textKey: "errors.codes.providerAuthFailed",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: true,
  },
  // 连不上上游是链路级故障，下一条同样会超时；读超时 / 中途断开只坏在这一条响应上。
  [DAB_ERROR_CODE.PROVIDER_CONNECT_TIMEOUT]: {
    textKey: "errors.codes.providerConnectTimeout",
    retryMode: "bounded",
    actions: ["retry", "dismiss"],
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.PROVIDER_READ_TIMEOUT]: {
    textKey: "errors.codes.providerReadTimeout",
    retryMode: "bounded",
    actions: ["retry", "dismiss"],
    pausesQueue: false,
  },
  [DAB_ERROR_CODE.PROVIDER_CONNECTION_FAILED]: {
    textKey: "errors.codes.providerConnectionFailed",
    retryMode: "bounded",
    actions: ["retry", "dismiss"],
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.PROVIDER_UPSTREAM_DISCONNECTED]: {
    textKey: "errors.codes.providerUpstreamDisconnected",
    retryMode: "bounded",
    actions: ["retry", "dismiss"],
    pausesQueue: false,
  },
  [DAB_ERROR_CODE.PROVIDER_OVERLOADED]: {
    textKey: "errors.codes.providerOverloaded",
    retryMode: "backoff",
    actions: ["retry", "dismiss"],
    pausesQueue: true,
  },
  // 历史已破损：同一会话每轮都会再失败，只能新建对话。
  [DAB_ERROR_CODE.INVALID_TOOL_HISTORY]: {
    textKey: "errors.codes.invalidToolHistory",
    retryMode: "none",
    actions: ["new_conversation", "dismiss"],
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.MODEL_NOT_AVAILABLE]: {
    textKey: "errors.codes.modelNotAvailable",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: true,
  },
  // 幂等键按请求生成，下一条消息自带新键，不受影响。
  [DAB_ERROR_CODE.IDEMPOTENCY_KEY_EXPIRED]: {
    textKey: "errors.codes.idempotencyKeyExpired",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: false,
  },
  [DAB_ERROR_CODE.MCP_TIMEOUT]: {
    textKey: "errors.codes.mcpTimeout",
    retryMode: "bounded",
    actions: ["retry", "dismiss"],
    pausesQueue: false,
  },
  [DAB_ERROR_CODE.MCP_TOOL_CALL_FAILED]: {
    textKey: "errors.codes.mcpToolCallFailed",
    retryMode: "bounded",
    actions: ["retry", "dismiss"],
    pausesQueue: false,
  },
  // 下一次发送会先换凭据租约，可自愈。
  [DAB_ERROR_CODE.DESKTOP_TOKEN_EXPIRED]: {
    textKey: "errors.codes.desktopTokenExpired",
    retryMode: "bounded",
    actions: ["retry", "dismiss"],
    pausesQueue: false,
  },
  [DAB_ERROR_CODE.DESKTOP_TOKEN_INVALID]: {
    textKey: "errors.codes.desktopTokenInvalid",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.DESKTOP_SESSION_REVOKED]: {
    textKey: "errors.codes.desktopSessionRevoked",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.COMPANY_SCOPE_AUTH_REQUIRED]: {
    textKey: "errors.codes.companyScopeAuthRequired",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.COMPANY_SCOPE_AUTH_FAILED]: {
    textKey: "errors.codes.companyScopeAuthFailed",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.COMPANY_SCOPE_FORBIDDEN]: {
    textKey: "errors.codes.companyScopeForbidden",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.MODEL_NOT_CALLABLE]: {
    textKey: "errors.codes.modelNotCallable",
    retryMode: "none",
    actions: ["refresh_models", "dismiss"],
    refreshModels: true,
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.MODEL_NOT_FOUND]: {
    textKey: "errors.codes.modelNotFound",
    retryMode: "none",
    actions: ["refresh_models", "dismiss"],
    refreshModels: true,
    clearInvalidModel: true,
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.CONTEXT_TIER_LIMIT_EXCEEDED]: {
    textKey: "errors.codes.contextTierLimitExceeded",
    retryMode: "none",
    actions: ["new_conversation", "dismiss"],
    pausesQueue: true,
  },
  // 同一次尝试仍在服务端进行，结果未定前接着发会建立在不完整的历史上。
  [DAB_ERROR_CODE.IDEMPOTENCY_REQUEST_IN_PROGRESS]: {
    textKey: "errors.codes.idempotencyRequestInProgress",
    retryMode: "wait_same_attempt",
    actions: ["dismiss"],
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.IDEMPOTENCY_KEY_REUSED]: {
    textKey: "errors.codes.idempotencyKeyReused",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: false,
  },
  [DAB_ERROR_CODE.IDEMPOTENCY_RETRY_UNSAFE]: {
    textKey: "errors.codes.idempotencyRetryUnsafe",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: false,
  },
  [DAB_ERROR_CODE.IDEMPOTENCY_STREAM_NOT_REPLAYABLE]: {
    textKey: "errors.codes.idempotencyStreamNotReplayable",
    retryMode: "none",
    actions: ["dismiss"],
    pausesQueue: false,
  },
  [DAB_ERROR_CODE.MODEL_HUB_TIMEOUT]: {
    textKey: "errors.codes.modelHubTimeout",
    retryMode: "bounded",
    actions: ["retry", "dismiss"],
    pausesQueue: false,
  },
  [DAB_ERROR_CODE.MODEL_HUB_UNAVAILABLE]: {
    textKey: "errors.codes.modelHubUnavailable",
    retryMode: "bounded",
    actions: ["retry", "dismiss"],
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.UPSTREAM_DISCONNECT]: {
    textKey: "errors.codes.upstreamDisconnect",
    retryMode: "bounded",
    actions: ["retry", "dismiss"],
    pausesQueue: false,
  },
  [DAB_ERROR_CODE.CACHE_PREFIX_DRIFT]: {
    textKey: "errors.codes.cachePrefixDrift",
    retryMode: "rebase",
    actions: ["dismiss"],
    pausesQueue: false,
  },
  [DAB_ERROR_CODE.MAX_TOKENS_TRUNCATED]: {
    textKey: "errors.codes.maxTokensTruncated",
    retryMode: "continue",
    actions: ["new_conversation", "dismiss"],
    pausesQueue: false,
  },
  // 回答本身已完成，只是用量未能同步落账；DAB outbox 后台补投，客户端异步轮询确认。
  // 不阻塞推理：用户可以继续发消息，服务端每次请求仍独立做准入。
  [DAB_ERROR_CODE.USAGE_ACCOUNTING_UNAVAILABLE]: {
    textKey: "errors.codes.usageAccountingUnavailable",
    retryMode: "accounting_hold",
    actions: ["dismiss"],
    blockInference: false,
    pausesQueue: false,
  },
  ...DAB_SKILL_ERROR_CATALOG,
  ...DAB_ACCOUNT_GATE_ERROR_CATALOG,
  // 上游吐出无效工具调用（如无名 tool_use）：sidecar 已自动重试一次、失败尝试的段已撤回；
  // 仍失败说明这一轮模型状态不稳，手动重试可能恢复，但不要让队列接着发。
  [DAB_ERROR_CODE.UPSTREAM_TOOL_CALL_INVALID]: {
    textKey: "errors.codes.upstreamToolCallInvalid",
    retryMode: "bounded",
    actions: ["retry", "dismiss"],
    pausesQueue: true,
  },
  // 模型下架 / 调不通且没有可接替的模型：原样重发还会失败，让用户就地选一个模型；
  // 顺带刷新目录，候选按刷新后的目录算。
  [DAB_ERROR_CODE.MODEL_UNAVAILABLE_NO_FALLBACK]: {
    textKey: "errors.codes.modelUnavailableNoFallback",
    retryMode: "none",
    actions: ["pick_model", "dismiss"],
    refreshModels: true,
    pausesQueue: true,
  },
  // 模型服务额度用尽：sidecar 已尝试换模型仍失败才会到这里，原样重发没有意义。
  [DAB_ERROR_CODE.PROVIDER_QUOTA_EXHAUSTED]: {
    textKey: "errors.codes.providerQuotaExhausted",
    retryMode: "none",
    actions: ["pick_model", "dismiss"],
    pausesQueue: true,
  },
  [DAB_ERROR_CODE.ENTITLEMENT_UNAVAILABLE]: {
    textKey: "errors.codes.entitlementUnavailable",
    retryMode: "bounded",
    actions: ["retry", "dismiss"],
    blockInference: true,
    pausesQueue: true,
  },
} as const satisfies Record<DabErrorCode, DabErrorDefinition>);
