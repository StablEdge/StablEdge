import { wireCallMetadata } from "../../entities/chat/wireToolCall";
import { SHELL_END_LINE, TOOL_RESULT_FRAME } from "../../generated/ipc_constants";

/** 结果段 metadata 里结构化结束原因的键（值为帧上 `shell_outcome` 原样，卡片由 `shellEndFromOutcome` 缩窄）。 */
export const SHELL_OUTCOME_METADATA_KEY = "shellOutcome";
/** 结果段 metadata 里「是否真正执行」的键；只写 false，执行过的结果段不带。 */
export const EXECUTED_METADATA_KEY = "executed";

/**
 * 工具帧写进 tool_call / tool_result 段的 metadata。
 *
 * 隐藏标记：落库但不渲染。`ask_user` / `artifact_report` 这类工具有专属卡片承载，通用工具卡会与之
 * 重复；但它们必须落库，否则下一轮用持久化段落重建历史时缺了这一对 call/result，与运行态的消息
 * 序列整体错位，守卫随即轮转 cache epoch 让整段 prompt cache 作废重建。渲染侧由
 * `buildRenderTurns` 统一跳过。
 *
 * 原样调用：`tool_start` 带的 `wire_name` / `wire_args`（见 wireToolCall），重建历史时用它。
 */
export function segmentMetadata(evt: Record<string, unknown>): Record<string, unknown> | undefined {
  const wire = wireCallMetadata(evt);
  return evt.hidden === true ? { hidden: true, ...wire } : wire;
}

/**
 * `tool_result` 帧上的 `shell_outcome`（仅 terminal 且末行是 `[shell_end …]` 时才有）存进结果段 metadata，
 * 随段落库，回放时卡片照样读到；帧上没有时 metadata 原样返回。
 */
export function withShellOutcome(
  metadata: Record<string, unknown> | undefined,
  evt: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const outcome = evt[SHELL_END_LINE.FRAME_FIELD];
  if (!outcome || typeof outcome !== "object" || Array.isArray(outcome)) return metadata;
  return { ...(metadata || {}), [SHELL_OUTCOME_METADATA_KEY]: outcome };
}

/**
 * `tool_result` 帧带 `executed: false`（网关 / 门禁 / 无人值守 / 用户拒绝拦下的调用）时存进结果段 metadata，
 * 随段落库，回放时卡片照样显示「未执行」；其它取值（含没带）metadata 原样返回。
 */
export function withExecuted(
  metadata: Record<string, unknown> | undefined,
  evt: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (evt[TOOL_RESULT_FRAME.EXECUTED_FIELD] !== false) return metadata;
  return { ...(metadata || {}), [EXECUTED_METADATA_KEY]: false };
}

/** 结果段 metadata 一次带上帧上的结构化标记（`shellOutcome`、`executed`）；帧上都没有时原样返回。 */
export function withResultFlags(
  metadata: Record<string, unknown> | undefined,
  evt: Record<string, unknown>,
): Record<string, unknown> | undefined {
  return withExecuted(withShellOutcome(metadata, evt), evt);
}

/** `{ [key]: value }`，值不是非空字符串时为空对象（展开后不写这个键）。 */
function nonEmptyString(key: string, value: unknown): Record<string, string> {
  return typeof value === "string" && value ? { [key]: value } : {};
}

/**
 * 长期记忆合卡（Q-286）：帧上的 group_id / group_size / group_leader 写进审批段 metadata；
 * `tool_permission_request` 与 `tool_permission_group` 共用。不合卡的帧返回空对象。
 */
export function permissionGroupMetadata(evt: Record<string, unknown>): Record<string, unknown> {
  if (typeof evt.group_id !== "string" || !evt.group_id) return {};
  return {
    groupId: evt.group_id,
    groupSize: typeof evt.group_size === "number" ? evt.group_size : 1,
    groupLeader: evt.group_leader !== false,
  };
}

/** `tool_permission_request` 帧写进审批段（tool_permission）的 metadata，状态从 pending 起。 */
export function permissionMetadata(
  evt: Record<string, unknown>,
  approvalId: string,
  toolName: string,
  toolInput: Record<string, unknown>,
): Record<string, unknown> {
  return {
    approvalId,
    toolName,
    toolInput,
    status: "pending",
    kind: typeof evt.kind === "string" ? evt.kind : undefined,
    timeoutSeconds: typeof evt.timeout_seconds === "number" ? evt.timeout_seconds : undefined,
    timeoutCategory: typeof evt.timeout_category === "string" ? evt.timeout_category : undefined,
    sessionKey: typeof evt.session_key === "string" ? evt.session_key : undefined,
    subagentLabel:
      (typeof evt.subagent_label === "string" && evt.subagent_label) ||
      (typeof evt.subagent_instance_id === "string" && evt.subagent_instance_id) ||
      (typeof evt.subagent_name === "string" && evt.subagent_name) ||
      undefined,
    turnWideAllowed: evt.turn_wide_allowed === true,
    approvalScope: evt.approval_scope === "single_call" ? "single_call" : undefined,
    mcp: evt.mcp,
    // 只给手机审批卡用（bridgeApproval）：桌面卡片不读，有值才写，不改变卡片行为。
    ...nonEmptyString("riskLevel", evt.risk_level),
    ...nonEmptyString("riskReason", evt.risk_reason),
    ...nonEmptyString("approvalMode", evt.approval_mode),
    ...permissionGroupMetadata(evt),
  };
}
