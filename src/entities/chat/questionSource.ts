/**
 * 提问卡的来源：子代理 / Team 成员通过 ask_user 发出、显示在父对话里的提问卡带这组字段。
 *
 * 字段名与 sidecar `python/app/tools/ask_user_source.py` 的 `QUESTION_SOURCE_*` 同值；父对话
 * 自己的提问卡不带，`parseQuestionSource` 返回 undefined。来源记进卡片 metadata，用于显示
 * 「来自子代理 xxx」，并在该 worker 结束（worker_done）时只撤它名下没答的卡片。
 */

export const QUESTION_SOURCE_FIELD = {
  WORKER_ID: "source_worker_id",
  NAME: "source_name",
  KIND: "source_kind",
} as const;

export const QUESTION_SOURCE_KIND = {
  SUBAGENT: "subagent",
  TEAM_MEMBER: "team_member",
} as const;

export type QuestionSourceKind = (typeof QUESTION_SOURCE_KIND)[keyof typeof QUESTION_SOURCE_KIND];

export interface QuestionSource {
  workerId: string;
  /** 子代理名或 Team 成员名；旧 sidecar 没给时为空，展示时退回 workerId。 */
  name: string;
  kind: QuestionSourceKind;
}

/** 卡片 segment metadata 里存来源的键。 */
export const QUESTION_SOURCE_META_KEY = "questionSource" as const;

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

function toKind(value: unknown): QuestionSourceKind {
  return value === QUESTION_SOURCE_KIND.TEAM_MEMBER
    ? QUESTION_SOURCE_KIND.TEAM_MEMBER
    : QUESTION_SOURCE_KIND.SUBAGENT;
}

/** 从 `ask_user_question` 帧解析来源；没有 worker 身份（父对话自己的提问）时返回 undefined。 */
export function parseQuestionSource(evt: Record<string, unknown>): QuestionSource | undefined {
  const workerId = text(evt[QUESTION_SOURCE_FIELD.WORKER_ID]);
  if (!workerId) return undefined;
  return {
    workerId,
    name: text(evt[QUESTION_SOURCE_FIELD.NAME]),
    kind: toKind(evt[QUESTION_SOURCE_FIELD.KIND]),
  };
}

/** 读 segment metadata 里存的来源；格式不对时当作没有来源。 */
export function readQuestionSource(
  metadata: Record<string, unknown> | undefined,
): QuestionSource | undefined {
  const raw = metadata?.[QUESTION_SOURCE_META_KEY];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const source = raw as Record<string, unknown>;
  const workerId = text(source.workerId);
  if (!workerId) return undefined;
  return { workerId, name: text(source.name), kind: toKind(source.kind) };
}
