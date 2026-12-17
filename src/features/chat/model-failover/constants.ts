/** 兜底模型切换与断网轮询的前端常量；reason 值与 sidecar `model_failover_constants.py` 一致。 */

export const NOTICE_SEG_TYPES = {
  MODEL_FAILOVER: "model_failover",
  NETWORK_WAIT: "network_wait",
  /** 写到输出上限、自动续写用满仍没写完（`output_limit_reached`，P-040c）：回答末尾一行灰字。 */
  OUTPUT_LIMIT: "output_limit",
} as const;

/** 输出上限提示段的文案（chat 命名空间）。 */
export const OUTPUT_LIMIT_NOTICE_I18N_KEY = "outputLimit.reached";

export const NETWORK_WAIT_STATUS = {
  WAITING: "waiting",
  RESTORED: "restored",
} as const;

/**
 * 段元数据里「本轮实际应答模型」的键：兜底切换后写入（随段持久化），回复底部模型标签优先读它；
 * `modelKey` 仍是用户发起时选的模型，模型切换分割线与问题导航只认 `modelKey`。
 */
export const RESPONDED_MODEL_META_KEY = "respondedModelKey";

/**
 * 段元数据里「这次切换的目标也没成功」的标记（0.4.6-2）：这一轮又从它切走，或者这一轮以错误结束时
 * 写在该段上（随段持久化），提示条据此不再说「本轮已由 to 完成」。
 */
export const FAILOVER_FAILED_META_KEY = "failoverFailed";

export const FAILOVER_REASON = {
  TRANSIENT_EXHAUSTED: "transient_exhausted",
  RATE_LIMITED: "rate_limited",
  MODEL_UNAVAILABLE: "model_unavailable",
  CONTEXT_OVERFLOW: "context_overflow",
  /** 这个模型的服务额度用尽（`PROVIDER_QUOTA_EXHAUSTED`），换模型。 */
  QUOTA_EXHAUSTED: "quota_exhausted",
  /** 不是故障：粘滞期间回试主模型成功，从兜底模型（from）切回主模型（to）。 */
  PRIMARY_RESTORED: "primary_restored",
} as const;

/** reason → i18n key（chat 命名空间）；未知 reason 回落通用文案。 */
export const FAILOVER_REASON_I18N_KEY: Record<string, string> = {
  [FAILOVER_REASON.TRANSIENT_EXHAUSTED]: "failover.reason.transientExhausted",
  [FAILOVER_REASON.RATE_LIMITED]: "failover.reason.rateLimited",
  [FAILOVER_REASON.MODEL_UNAVAILABLE]: "failover.reason.modelUnavailable",
  [FAILOVER_REASON.CONTEXT_OVERFLOW]: "failover.reason.contextOverflow",
  [FAILOVER_REASON.QUOTA_EXHAUSTED]: "failover.reason.quotaExhausted",
};
export const FAILOVER_REASON_FALLBACK_I18N_KEY = "failover.reason.unknown";

/**
 * 切换提示条正文按对话当前模型三选一：已改用 to / 仍是 from（下一条仍用 from）/
 * 用户之后另选了别的模型（只说本轮，不再断言下一条用什么）。
 */
export const FAILOVER_NOTICE_I18N_KEY = {
  ADOPTED: "failover.turnHandledAdopted",
  NEXT_USES_FROM: "failover.turnHandled",
  TURN_ONLY: "failover.turnHandledOnly",
  /** 切回主模型（reason=primary_restored）。 */
  RESTORED: "failover.primaryRestored",
  /** 切过去的模型也没成功（段上有 `FAILOVER_FAILED_META_KEY`）。 */
  FAILED: "failover.turnFailed",
} as const;

/** 切换提示条上「以后改用 Y」按钮：与提示条同色的文字按钮（语义 token）。 */
export const FAILOVER_ADOPT_BUTTON_CLASS =
  "shrink-0 whitespace-nowrap rounded text-caption font-medium text-info transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-info-border";

/** 毫秒 / 秒换算。 */
export const MS_PER_SECOND = 1000;
/** sidecar 未带 poll_interval 时的默认轮询间隔（与 NETWORK_POLL_INTERVAL_SECONDS 一致）。 */
export const DEFAULT_NETWORK_POLL_INTERVAL_SECONDS = 5;

/** 兜底链最多几项；与 sidecar MAX_FALLBACK_CHAIN_LENGTH 一致。 */
export const MAX_FALLBACK_CHAIN_LENGTH = 10;
