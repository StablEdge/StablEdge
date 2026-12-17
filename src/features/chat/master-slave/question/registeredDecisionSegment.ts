/**
 * 提醒条从卡片注册表取卡的说法：标题、摘要与卡头一致（统一卡片方案 S3 起提问家族已登记；
 * 12-01 起审批家族也走注册表，摘要取结构化字段，不再取 Agent 填的 `action_name`）。
 * 注册表在 components 层，decision-card 不直接依赖它，由提醒条容器把这个解析器注入进去。
 * 认不出的段返回 null，由 decision-card 的适配层 `describeDecisionSegment` 兜底。
 */
import type { ChatSegment, UserQuestionSpec } from "../../../../entities/chat/types";
import {
  questionDecisionRegistry,
  type QuestionCardInput,
} from "../../../../components/Chat/chatCards/questionDecisionKinds";
import { resolveApprovalKind } from "../../../../components/Chat/chatCards/approvalDecisionKinds";
import type { ApprovalCardInput } from "../../../../components/Chat/chatCards/approvalInput";
import { toolPermissionPart } from "../../../../stores/renderTurnsMetaParts";
import { decisionTitleKey } from "../../decision-card/decisionRegistry";
import type { DecisionSegmentInfo } from "../../decision-card/pendingDecisionModel";
import { MIRROR_SEG } from "./mirrorConstants";

const QUESTIONS_META = "questions";
const QUESTION_ID_META = "questionId";

/** 注册表的 match / summary 只看入参；作答回调是卡片渲染用的，这里不会被调用。 */
const ignoreSubmit = (): undefined => undefined;
/** 提醒条不画倒计时，认卡也不看它。 */
const NO_TIMING = { remainingSeconds: null, category: "" } as const;

function isSpec(value: unknown): value is UserQuestionSpec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 摘要只占一行：折叠换行与连续空白。 */
function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function resolveQuestion(segment: ChatSegment): DecisionSegmentInfo | null {
  const meta = segment.metadata ?? {};
  const specs = meta[QUESTIONS_META];
  if (!Array.isArray(specs)) return null;
  const questionId = typeof meta[QUESTION_ID_META] === "string" ? meta[QUESTION_ID_META] : "";
  const inputs: QuestionCardInput[] = specs
    .filter(isSpec)
    .map((spec) => ({ questionId, onSubmit: ignoreSubmit, spec }));
  // 与卡片分派同一个挑法：一批里出现多种时取注册在前的那种。
  const picked = questionDecisionRegistry.pick(inputs);
  if (!picked) return null;
  return {
    titleKey: picked.entry.titleKey,
    summary: picked.entry.summary(picked.input),
    navigable: picked.entry.navigable,
  };
}

/** 确认卡：段 metadata 与对话里画卡用同一份映射（`toolPermissionPart`），按注册表认卡。 */
function resolveApproval(segment: ChatSegment): DecisionSegmentInfo | null {
  const part = toolPermissionPart(segment);
  if (part.type !== "tool_permission") return null;
  const { type: _type, seqNo: _seqNo, ...card } = part;
  const input: ApprovalCardInput = {
    ...card,
    approvalMode: "standard",
    turnWideAllowed: card.turnWideAllowed === true,
    onApprove: ignoreSubmit,
    timing: NO_TIMING,
  };
  const entry = resolveApprovalKind(input);
  return {
    titleKey: decisionTitleKey(entry, input),
    summary: oneLine(entry.summary(input)),
    navigable: entry.navigable,
  };
}

export function resolveRegisteredDecision(segment: ChatSegment): DecisionSegmentInfo | null {
  if (segment.segType === MIRROR_SEG.ASK) return resolveQuestion(segment);
  if (segment.segType === MIRROR_SEG.PERMISSION) return resolveApproval(segment);
  return null;
}
