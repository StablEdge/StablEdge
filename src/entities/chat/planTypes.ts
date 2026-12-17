/** Plan and Harness persistence types. */
export interface PlanTodo {
  id: string;
  content: string;
  status:
    | "pending"
    | "in_progress"
    | "awaiting_review"
    | "revision_required"
    | "completed"
    | "completed_unverified";
  acceptance_criteria?: string[];
  expected_artifacts?: string[];
  verification?: string[];
  reviewReason?: string;
  reviewFeedback?: string;
  degradedReason?: string;
  /** 旧 forced_pass checkpoint 兼容字段。 */
  forcedPass?: boolean;
}

export interface TodoItem {
  id: string;
  content: string;
  activeForm: string;
  status: "pending" | "in_progress" | "completed";
}

export interface StoredPlan {
  plan_id: string;
  title: string;
  summary: string;
  todos: PlanTodo[];
  assumptions?: string[];
  open_questions?: string[];
  answered_questions?: Record<string, string>;
  original_request?: string;
  status?: string;
  /** Planner L1 todo id → Executor 细粒度 L2 清单。 */
  executionTodos?: Record<string, TodoItem[]>;
  harnessResume?: HarnessResumeProjection;
  /** 卡内修改产出的新方案：被替代的旧方案 id（`plan_done.supersedes`）。 */
  supersedes?: string;
  /** 只出现在发给 sidecar 的 `plan_context` 上：`revise` 表示卡内修改（`PLAN_CONTEXT_INTENT`）。 */
  intent?: string;
  /** 与 `intent=revise` 成对：被修改的旧方案 id。 */
  revise_of?: string;
}

/**
 * Complex 计划停下的原因（续跑卡据此区分文案）：
 * - `paused`：本轮正常结束、计划还没做完，在等用户回复；
 * - `interrupted`：本轮出错、被用户停止或应用中途退出。
 */
export const HARNESS_STOP_KIND = {
  PAUSED: "paused",
  INTERRUPTED: "interrupted",
} as const;

export type HarnessStopKind = (typeof HARNESS_STOP_KIND)[keyof typeof HARNESS_STOP_KIND];

/** 方案卡内修改：修改说明 + 卡上已填的答案（问题原文 → 答案）。 */
export type RevisePlanHandler = (
  plan: StoredPlan,
  instruction: string,
  answeredQuestions: Record<string, string>,
) => void;

export interface HarnessResumeProjection {
  schemaVersion: number;
  planId: string;
  revision: number;
  lifecycle: "active" | "completed" | "abandoned";
  resumable: boolean;
  /**
   * 流已停下、计划可续跑，该显示续跑卡（历史字段名：暂停与中断都为 true，
   * 手机端 `harnessPlanOf` 也按它判断）。具体是哪一种看 `stopKind`。
   */
  interrupted: boolean;
  /** 停下的原因；缺省（旧数据、加载时拿不到信号）按暂停处理。 */
  stopKind?: HarnessStopKind;
  currentTodoIndex: number;
  currentTodoId?: string;
  currentTodoStatus?: string;
  currentExecutionTodos?: TodoItem[];
  updatedAt?: number;
}
