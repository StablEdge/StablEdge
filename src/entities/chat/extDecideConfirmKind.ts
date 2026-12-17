/**
 * 「处理外部审批」确认卡（0.4.6 P8，S18–S20）的题面：sidecar `issue` 工具 `decide_external` 发出的
 * `input_kind=task_action_confirm`，`questions[0].task_action.action = "decide_external"`。字段照 sidecar
 * 载荷：`decision`、`platform`、`url`、`intake_id` / `issue_id`、`reason`、`thread_id`、`preview{title, from, due_at}`。
 * 作答沿用「处理同事任务」卡的确认标记（`TASK_ACTION_MARKER`）。外部原文只当纯文本显示。
 */
export const TASK_ACTION_DECIDE_EXTERNAL = "decide_external";

export const EXT_CARD_DECISION = { APPROVE: "approve", REJECT: "reject" } as const;
export type ExtCardDecision = (typeof EXT_CARD_DECISION)[keyof typeof EXT_CARD_DECISION];

const FIELD = {
  TASK_ACTION: "task_action",
  ACTION: "action",
  DECISION: "decision",
  PLATFORM: "platform",
  URL: "url",
  INTAKE_ID: "intake_id",
  ISSUE_ID: "issue_id",
  REASON: "reason",
  THREAD_ID: "thread_id",
  PREVIEW: "preview",
  TITLE: "title",
  FROM: "from",
  DUE_AT: "due_at",
} as const;

export interface ExtDecideSpec {
  decision: ExtCardDecision;
  /** 来源 id（`IntakeSource`），界面按来源名显示，认不出时原样显示。 */
  platform: string;
  url: string;
  intakeId: string;
  issueId: string;
  /** 拒绝原因（Agent 起草，本人可改，不能清空）。 */
  reason: string;
  threadId: string;
  title: string;
  from: string;
  dueAt: number | null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** 只认 http(s) 链接，其余（含 javascript: 之类）一律丢掉。 */
function safeUrl(value: unknown): string {
  const raw = text(value).trim();
  return /^https?:\/\//i.test(raw) ? raw : "";
}

/** 取出 decide_external 题面；不是这个动作、方向不认识或缺目标时返回 null。 */
export function parseExtDecideConfirm(item: Record<string, unknown>): ExtDecideSpec | null {
  const spec = record(item[FIELD.TASK_ACTION]);
  if (!spec || text(spec[FIELD.ACTION]) !== TASK_ACTION_DECIDE_EXTERNAL) return null;
  const decision = text(spec[FIELD.DECISION]);
  if (decision !== EXT_CARD_DECISION.APPROVE && decision !== EXT_CARD_DECISION.REJECT) return null;
  const intakeId = text(spec[FIELD.INTAKE_ID]);
  const issueId = text(spec[FIELD.ISSUE_ID]);
  if (!intakeId && !issueId) return null;
  const preview = record(spec[FIELD.PREVIEW]);
  const dueAt = preview?.[FIELD.DUE_AT];
  return {
    decision,
    platform: text(spec[FIELD.PLATFORM]),
    url: safeUrl(spec[FIELD.URL]),
    intakeId,
    issueId,
    reason: text(spec[FIELD.REASON]),
    threadId: text(spec[FIELD.THREAD_ID]),
    title: text(preview?.[FIELD.TITLE]),
    from: text(preview?.[FIELD.FROM]),
    dueAt: typeof dueAt === "number" && Number.isFinite(dueAt) ? dueAt : null,
  };
}
