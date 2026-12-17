/**
 * 对话里"正在等用户介入"的那张卡：未答的提问（含账号密码 / 密钥）与未决的工具审批。
 * 标签页据此换成对应卡片的图标并挂红色角标，用户不必切进去也知道这条对话卡住了。
 */
import type { ChatSegment } from "../../../entities/chat/types";
import { SECRET_ENV_INPUT_KINDS } from "../../../entities/chat/secretInputKinds";
import { memoBySegments } from "../../../entities/chat/segmentLookup";
import { approvalDeadlineOf } from "../../../entities/chat/approvalDeadline";
import { isPendingApprovalOverdue } from "../decision-card/approvalOverdue";

export const INTERVENTION_KIND = {
  QUESTION: "question",
  SECRET: "secret",
  PERMISSION: "permission",
} as const;

export type InterventionKind = (typeof INTERVENTION_KIND)[keyof typeof INTERVENTION_KIND];

/** chat 命名空间里各类介入的提示文案：标签图标与侧栏状态位共用。 */
export const INTERVENTION_TITLE_KEYS: Readonly<Record<InterventionKind, string>> = {
  [INTERVENTION_KIND.QUESTION]: "tabs.intervention.question",
  [INTERVENTION_KIND.SECRET]: "tabs.intervention.secret",
  [INTERVENTION_KIND.PERMISSION]: "tabs.intervention.permission",
};

export type PendingIntervention = {
  kind: InterventionKind;
  /** 审批对应的工具名，用于复用工具卡的图标。 */
  toolName?: string;
};

const SEG_ASK_QUESTION = "ask_question";
const SEG_TOOL_PERMISSION = "tool_permission";
const PERMISSION_PENDING = "pending";
const SECRET_INPUT_KINDS: ReadonlySet<string> = new Set(["credential", ...SECRET_ENV_INPUT_KINDS]);

function isSecretQuestion(metadata: Record<string, unknown>): boolean {
  const questions = metadata.questions;
  if (!Array.isArray(questions)) return false;
  return questions.some(
    (item: unknown) =>
      !!item &&
      typeof item === "object" &&
      SECRET_INPUT_KINDS.has(String((item as { inputKind?: unknown }).inputKind ?? "")),
  );
}

function interventionOf(segment: ChatSegment): PendingIntervention | null {
  // 先按段类型排除：绝大多数段不是介入卡，不必读 metadata（更不必为缺省值分配对象）。
  if (segment.segType !== SEG_ASK_QUESTION && segment.segType !== SEG_TOOL_PERMISSION) return null;
  const metadata = segment.metadata ?? {};
  if (segment.segType === SEG_ASK_QUESTION) {
    if (metadata.answer || metadata.answerExpired) return null;
    return {
      kind: isSecretQuestion(metadata) ? INTERVENTION_KIND.SECRET : INTERVENTION_KIND.QUESTION,
    };
  }
  if (segment.segType === SEG_TOOL_PERMISSION) {
    if ((metadata.status ?? PERMISSION_PENDING) !== PERMISSION_PENDING) return null;
    const toolName = typeof metadata.toolName === "string" ? metadata.toolName : "";
    return { kind: INTERVENTION_KIND.PERMISSION, toolName };
  }
  return null;
}

type Candidate = { found: PendingIntervention; segment: ChatSegment };

/**
 * 从最新往前的待处理卡候选：遇到一张不会过期的卡（提问、没有截止时间的确认）就停。
 * 标签栏每次 store 更新都对每个标签调用：没有介入卡时要扫到头，结果按段数组引用缓存，
 * 没在输出的对话不再重复扫描。是否已过截止时间取决于当前时间和限时设置，不进缓存，调用时再判。
 */
const pendingCandidates = memoBySegments((segments: readonly ChatSegment[]): Candidate[] => {
  const candidates: Candidate[] = [];
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const found = interventionOf(segments[i]);
    if (!found) continue;
    candidates.push({ found, segment: segments[i] });
    if (found.kind !== INTERVENTION_KIND.PERMISSION || approvalDeadlineOf(segments[i]) === null) {
      break;
    }
  }
  return candidates;
});

/** 取最新一张仍在等待的介入卡；已过截止时间的确认卡（哪怕还标着 pending）不算，没有则返回 null。 */
export function pendingInterventionOf(
  segments: readonly ChatSegment[] | undefined,
  now: number = Date.now(),
): PendingIntervention | null {
  if (!segments) return null;
  for (const { found, segment } of pendingCandidates(segments)) {
    if (!isPendingApprovalOverdue(segment, now)) return found;
  }
  return null;
}

const KEY_SEPARATOR = ":";

/**
 * 序列化成字符串供 store selector 比较：流式 token 每次都会换 segments 引用，
 * 返回对象会让整条标签栏跟着重渲。
 */
export function interventionKey(intervention: PendingIntervention | null): string {
  if (!intervention) return "";
  return [intervention.kind, intervention.toolName ?? ""].join(KEY_SEPARATOR);
}

export function parseInterventionKey(key: string): PendingIntervention | null {
  if (!key) return null;
  const index = key.indexOf(KEY_SEPARATOR);
  const kind = key.slice(0, index) as InterventionKind;
  const toolName = key.slice(index + 1);
  return toolName ? { kind, toolName } : { kind };
}
