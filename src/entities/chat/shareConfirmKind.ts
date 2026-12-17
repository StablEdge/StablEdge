/**
 * 「转发给同事」确认卡（sidecar `share_with_colleague` 发出的 `input_kind=share_confirm`）的题面。
 * 取值与 sidecar `app/agent/share_context/constants.py` 一致：卡片只回确认标记
 * （`share_sent` / `share_cancelled`），回执摘要放在 free_text。
 */
export const INPUT_KIND_SHARE_CONFIRM = "share_confirm";

export const SHARE_CONFIRM_MARKER = {
  SENT: "share_sent",
  CANCELLED: "share_cancelled",
} as const;

/** Agent 选的内容范围（sidecar `CONTENT_SCOPES`）。 */
export const SHARE_CONFIRM_SCOPE = {
  LAST_TURN: "last_turn",
  SELECTED: "selected",
  SUMMARY: "summary",
  /** 只发一句话：不带对话内容，正文就是 note。 */
  MESSAGE: "message",
} as const;
export type ShareConfirmScope = (typeof SHARE_CONFIRM_SCOPE)[keyof typeof SHARE_CONFIRM_SCOPE];

/** `questions[0].share` 里的字段名（sidecar `ARG_*` / `CARD_*` / `SOURCE_*`）。 */
const FIELD = {
  SHARE: "share",
  RECIPIENTS: "recipients",
  SCOPE: "content_scope",
  NOTE: "note",
  THREAD_ID: "thread_id",
  SOURCE: "source",
  BEFORE_TURN_ID: "before_turn_id",
} as const;

const SCOPES: ReadonlySet<string> = new Set(Object.values(SHARE_CONFIRM_SCOPE));

export interface ShareConfirmSpec {
  /** Agent 写的收件人名字（原文，由卡片匹配成同事）。 */
  recipients: string[];
  scope: ShareConfirmScope;
  /** Agent 拟的留言，可为空；message 范围下就是要发的那句话。 */
  note: string;
  /** 发起转发的对话。 */
  threadId: string;
  /** last_turn：本轮的 turn id，卡片取它之前最近一轮完整问答；其他范围为 null。 */
  beforeTurnId: string | null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** 从 `ask_user_question` 的题目里取出 share 题面；字段缺失或范围不认识时返回 null。 */
export function parseShareConfirm(item: Record<string, unknown>): ShareConfirmSpec | null {
  const share = record(item[FIELD.SHARE]);
  if (!share) return null;
  const scope = text(share[FIELD.SCOPE]);
  if (!SCOPES.has(scope)) return null;
  const source = record(share[FIELD.SOURCE]);
  const recipients = Array.isArray(share[FIELD.RECIPIENTS])
    ? (share[FIELD.RECIPIENTS] as unknown[]).map(text).filter((name) => name.trim() !== "")
    : [];
  const beforeTurnId = text(source?.[FIELD.BEFORE_TURN_ID]);
  return {
    recipients,
    scope: scope as ShareConfirmScope,
    note: text(share[FIELD.NOTE]),
    threadId: text(share[FIELD.THREAD_ID]) || text(source?.[FIELD.THREAD_ID]),
    beforeTurnId: beforeTurnId || null,
  };
}

/** 卡片作答：只回确认标记；发送成功时 free_text 是回执摘要。 */
export function shareConfirmAnswer(questionId: string, marker: string, receipt = ""): string {
  return JSON.stringify({
    answers: [{ question_id: questionId, selected: [marker], free_text: receipt }],
  });
}
