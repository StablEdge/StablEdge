/** Subagent and approval domain types. */
import type { TodoItem } from "./planTypes";

/**
 * 子代理隐藏线程的 threadId 前缀（跨进程契约，docs/events.md §2.1.1）：
 * 与 sidecar LangGraph checkpoint thread_id（`delegate.SUBAGENT_THREAD_PREFIX`）
 * 对齐——`subagent-{worker_id}`。隐藏线程不进侧栏列表（thread.is_hidden=1），
 * 仅经右侧 sub_agent 标签页查看。
 */
export const SUBAGENT_THREAD_PREFIX = "subagent-";

/** worker_id → 子代理隐藏线程 id。 */
export function subagentThreadId(workerId: string): string {
  return `${SUBAGENT_THREAD_PREFIX}${workerId}`;
}

export function isSubagentThreadId(threadId: string | null | undefined): boolean {
  return Boolean(threadId?.startsWith(SUBAGENT_THREAD_PREFIX));
}

/**
 * 子代理对话状态（worker_state.phase，跨进程契约见 docs/events.md）：运行中 / 等主 Agent 回答 /
 * 已交付且实例还在可续聊。`ended` 是前端自己记的：本轮已结束且没有留下可续聊的实例。
 */
export type SubagentPhase = "running" | "waiting" | "idle" | "ended";

/**
 * 子代理模型档位（worker_spawned.tier，跨进程契约见 docs/events.md）：与 sidecar
 * `subagent_runtime.constants.TIERS` 逐字一致；`standard` 是默认档，卡片不额外标注。
 */
export const SUBAGENT_TIERS = ["fast", "standard", "deep"] as const;
export type SubagentTier = (typeof SUBAGENT_TIERS)[number];
export const SUBAGENT_TIER_DEFAULT: SubagentTier = "standard";

export function parseSubagentTier(value: unknown): SubagentTier | undefined {
  return SUBAGENT_TIERS.find((tier) => tier === value);
}

/** 子代理用 ask_main 向主 Agent 提的、还没回答的问题。 */
export interface SubagentQuestion {
  questionId: string;
  question: string;
  options: string[];
}

/** 子代理的对话能力与当前状态（worker_spawned / worker_state）。 */
export interface SubagentDialogState {
  /** 实例最近一轮的 worker；插话与续聊都发给它。 */
  workerId?: string;
  phase?: SubagentPhase;
  steerable?: boolean;
  dialog?: boolean;
  interactive?: boolean;
  question?: SubagentQuestion;
  /** 上一次在标签页里发送被拒的错误码（docs/error-codes.md §9）；下一次发送成功时清空。 */
  dialogError?: string;
}

export interface SubagentTabMeta extends SubagentDialogState {
  threadId: string;
  instanceId?: string;
  parentThreadId: string;
  workspaceUuid: string | null;
  title: string;
  capability?: string;
}

export interface WorkerInfo extends Pick<
  SubagentDialogState,
  "phase" | "steerable" | "dialog" | "interactive" | "question"
> {
  id: string;
  title: string;
  task?: string;
  instanceId?: string;
  instanceThreadId?: string;
  parentThreadId?: string;
  capability?: string;
  /** 子代理实际执行所用模型（来自 worker_* 事件的 model_key）。 */
  modelKey?: string;
  /** 兜底切换后实际应答的模型（worker_model_failover.to_model）；没切换过时为空。 */
  respondedModelKey?: string;
  /** 子代理模型档位（worker_spawned.tier）；旧事件没有这个字段。 */
  tier?: SubagentTier;
  /** `cancelled`：用户在卡片上单独中止了这个子任务（worker_done.cancelled）。 */
  status: "pending" | "running" | "done" | "error" | "cancelled";
  answer?: string;
  /** 团队成员没做完，`answer` 是他向负责人提的问题（worker_done.asks_lead）。 */
  asksLead?: boolean;
  /** 在排队等沙箱槽位时的位置（worker_state.phase=queued，从 1 开始）；开跑后清空。 */
  queuePosition?: number;
  /** 在准备沙箱（worker_state.phase=snapshotting：建分支、非 git 项目先拍快照）；分到槽位或结束时清空。 */
  preparing?: boolean;
  /** 子代理自己的进度清单（worker_todo_update），不是父对话的 todo_list。 */
  todos?: TodoItem[];
  /** 带着主对话记忆运行（worker_spawned.context_fork）；转成正式对话时连同主对话前缀一起复制。 */
  contextFork?: boolean;
  /** 可写子代理在沙箱里工作的分支名（worker_spawned.branch）；卡片据此显示分支操作。 */
  branch?: string;
}

export interface WorkerGroupData {
  workers: WorkerInfo[];
  allDone: boolean;
}

/**
 * 工具审批放行档次。三档是互斥的单选，不是两个布尔的组合——历史上
 * `sessionWide` 单布尔无法表达"本轮全部允许"，加第二个布尔又会出现
 * `turnWide && !sessionWide` 这种无意义组合，故收敛成枚举。
 *
 * - `once`：只放行这一次；
 * - `category`：本轮内买断同类确认（sidecar `session_approval_key` 归类）；
 * - `turn`：本轮内买断所有允许总放行的类别（装技能 / 插件 worker 除外）。
 */
export type ApprovalScope = "once" | "category" | "turn";

/** 工具审批请求的 wire 约束；`single_call` 表示 UI 只能对当前调用做决定。 */
export type ToolPermissionApprovalScope = "single_call";
