/**
 * 方案卡（`StoredPlan.status`）的状态取值与执行轮发给模型的固定句。
 *
 * 状态由 sidecar `normalize_plan_payload`（`awaiting_confirmation`）与前端流处理器写入；
 * `handed_off` / `superseded` 只由前端写入，见 docs/events.md「Plan 方案状态」。
 */
export const PLAN_STATUS = {
  AWAITING_CONFIRMATION: "awaiting_confirmation",
  /** 正在执行：只有 harness（Agent Complex）方案会长期停在这个状态。 */
  EXECUTING: "executing",
  /** 已交给 Agent 执行：执行轮正常结束后写入，进度由 agent 的 todo 清单承载。 */
  HANDED_OFF: "handed_off",
  /** 已被修改后的新方案替代（`plan_done.supersedes`），不可再执行。 */
  SUPERSEDED: "superseded",
  COMPLETED: "completed",
  ABANDONED: "abandoned",
} as const;

export type PlanStatus = (typeof PLAN_STATUS)[keyof typeof PLAN_STATUS];

/**
 * 执行方案时原始需求为空的兜底正文。这句是发给模型的，不走 i18n；
 * 必须与 sidecar `orchestrator.PLAN_EXECUTE_FALLBACK_REQUEST` 逐字一致。
 */
export const PLAN_EXECUTE_FALLBACK_REQUEST = "请按已确认方案开始执行。";

/** 执行轮 assistant 段 metadata 里记下的方案 id，`done` 收尾时据此写回 `handed_off`。 */
export const PLAN_EXECUTION_META_KEY = "planExecutionId";

/**
 * 发给 sidecar 的 `plan_context.intent` 取值；与 `python/app/api/agent/plan_revise.py`
 * `PLAN_INTENT_REVISE` 同值。只有显式 `revise` 才按卡内修改处理，执行方案不带 intent。
 */
export const PLAN_CONTEXT_INTENT = {
  REVISE: "revise",
} as const;
