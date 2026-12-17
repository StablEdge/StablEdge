import type { ChatSegment, HistoryEntry } from "../entities/chat/types";
import { sortSegments, buildRenderTurns } from "./renderTurns";
import { getSegmentImageAttachments } from "./historyLegacy";
import { buildAssistantTurnEntries, withAnchor } from "./historyAssistantTurn";
import {
  historyCharBudget,
  trimHistoryToBudgetDetailed,
  type HistoryTrimResult,
} from "./historyTrim";

export { MISSING_TOOL_RESULT_TEXT } from "./historyAssistantTurn";

// 摘要 handoff 前缀：与 sidecar `compact.py` 的 `SUMMARY_HANDOFF_PREFIX` 逐字一致——
// 下轮 history 重建出的摘要条目要让模型读到与「压缩刚发生的那一轮」完全相同的上下文
// 形态，sidecar 也按这条消息的全文计算上下文周期的锚点。同事转发的整段摘要据此剥掉前缀。
export const SUMMARY_HANDOFF_PREFIX =
  "This conversation was compacted from an earlier, longer exchange. " +
  "Below is the handoff state capturing everything needed to continue. " +
  "Large tool outputs were intentionally omitted — re-run the referenced " +
  "tools/paths if full detail is required. " +
  "Continue the work naturally based on this context.\n\n";

/**
 * 用户轮次实际发给模型的版本：sidecar 回传的全文（含它追加的技能点名、代码引用等），
 * 或超长正文转存后的首尾片段 + 文件标签，而不是气泡里的原文。
 */
function getUserModelContent(turnSegments: ChatSegment[]): string | undefined {
  for (const segment of turnSegments) {
    if (segment.segType !== "user") continue;
    const modelContent = segment.metadata?.modelContent;
    if (typeof modelContent === "string" && modelContent) return modelContent;
  }
  return undefined;
}

function getUserDefinitionState(turnSegments: ChatSegment[]): Record<string, unknown> | undefined {
  for (const segment of turnSegments) {
    if (segment.segType !== "user") continue;
    const state = segment.metadata?.definitionState;
    if (state && typeof state === "object" && !Array.isArray(state)) {
      return state as Record<string, unknown>;
    }
  }
  return undefined;
}

/** 旧版前端把进出工作树的说明拼进了这轮用户消息的正文，并在 segment 上留了 `worktreeNote` 标记。 */
function hasLegacyWorktreeNote(turnSegments: ChatSegment[]): boolean {
  return turnSegments.some(
    (segment) => segment.segType === "user" && segment.metadata?.worktreeNote != null,
  );
}

/** 摘要 metadata 里的 `coversThroughSeqNo`；缺失或不是有限整数时为 undefined（走旧切法）。 */
export function coversThroughSeqNoOf(summary: ChatSegment): number | undefined {
  const covers = summary.metadata?.coversThroughSeqNo;
  return typeof covers === "number" && Number.isInteger(covers) ? covers : undefined;
}

/**
 * 以最新一条 summary segment 为切点拆分历史。
 *
 * 后台压缩换入的摘要带 `coversThroughSeqNo`（非阻断式上下文压缩设计 §5.1）：seqNo 不大于它的
 * segment 已压进摘要，其后的是原样保留的尾部。摘要 segment 是换入时追加在末尾的，seqNo 比尾部
 * 大，所以要显式排除摘要自身，而不能拿它的 seqNo 当切点。
 *
 * 同步压缩与旧记录没有该字段：压缩发生在 agent 轮与轮之间（无在途 tool call），
 * summary segment 的 seqNo 就是精确切点——其前的所有 segment 已被压进摘要，重发
 * 即浪费（也会再次触发压缩，形成「每轮白做」循环），其后的原样保留。
 * 多次压缩时取最新一条（旧摘要内容已被新摘要覆盖）。
 *
 * 摘要 handoff 与附件条目不对应真实 segment，不写 `anchor_seq`。
 */
function splitAtLatestSummary(sorted: ChatSegment[]): {
  prefix: HistoryEntry[];
  effective: ChatSegment[];
  summary?: ChatSegment;
} {
  let latestSummary: ChatSegment | undefined;
  for (let i = sorted.length - 1; i >= 0; i--) {
    if (sorted[i].segType === "summary") {
      latestSummary = sorted[i];
      break;
    }
  }
  if (!latestSummary || !latestSummary.content) {
    return { prefix: [], effective: sorted };
  }
  const summary = latestSummary;

  const activeSkills = activeSkillsOf(summary);
  const prefix: HistoryEntry[] = [
    {
      type: "human",
      role: "user",
      content: SUMMARY_HANDOFF_PREFIX + summary.content,
      ...(activeSkills.length > 0 ? { active_skills: activeSkills } : {}),
    },
  ];
  const attachmentsText = (summary.metadata?.attachmentsText as string) || "";
  if (attachmentsText) {
    prefix.push({ type: "human", role: "user", content: attachmentsText });
  }
  const cutSeqNo = coversThroughSeqNoOf(summary) ?? summary.seqNo;
  return {
    prefix,
    effective: sorted.filter((segment) => segment.seqNo > cutSeqNo && segment !== summary),
    summary,
  };
}

function activeSkillsOf(summary: ChatSegment): string[] {
  const skills = summary.metadata?.activeSkills;
  return Array.isArray(skills)
    ? skills.filter((name): name is string => typeof name === "string" && name.length > 0)
    : [];
}

/**
 * 把压缩后补发的 head 放回它当时的位置（方案甲，非阻断式上下文压缩设计 §4.6）。
 *
 * sidecar 把它接在压缩时已有消息的末尾：同步压缩是摘要与附件之后，换入是原样保留的尾部之后。
 * 摘要 segment 的 seqNo 早于压缩之后产生的所有 segment，故插在第一条锚点大于它的条目之前；没有就放末尾。
 * 不写 `anchor_seq`：它不对应真实 segment，也不能当后台压缩的切点。
 */
function withReissuedHead(history: HistoryEntry[], summary?: ChatSegment): HistoryEntry[] {
  const text = summary?.metadata?.reissueHead;
  if (!summary || typeof text !== "string" || !text) return history;
  const state = summary.metadata?.reissueDefinitionState;
  const entry: HistoryEntry = {
    type: "human",
    role: "user",
    content: text,
    ...(state && typeof state === "object" && !Array.isArray(state)
      ? { definition_state: state as Record<string, unknown> }
      : {}),
  };
  const index = history.findIndex(
    (item) => typeof item.anchor_seq === "number" && item.anchor_seq > summary.seqNo,
  );
  const at = index < 0 ? history.length : index;
  return [...history.slice(0, at), entry, ...history.slice(at)];
}

export function buildHistoryFromSegments(
  segments: ChatSegment[],
  contextWindow?: number,
): HistoryEntry[] {
  return buildHistoryFromSegmentsDetailed(segments, contextWindow).history;
}

export type HistoryBuildResult = HistoryTrimResult;

/**
 * 由 segment 重建发给 sidecar 的 history。每个由 segment 组成的条目带 `anchor_seq`
 * （首个 segment 的 seqNo），裁剪只整组删条目、不改写条目，锚点随条目保留。
 */
export function buildHistoryFromSegmentsDetailed(
  segments: ChatSegment[],
  contextWindow?: number,
): HistoryBuildResult {
  const history: HistoryEntry[] = [];
  const { prefix, effective, summary } = splitAtLatestSummary(sortSegments(segments));
  // 历史要的是"运行态发生过什么"，不是"界面画了什么"：隐藏工具不渲染，但少了它们
  // 重建的消息序列就与运行态错位，整段 prompt cache 每轮作废重建。
  const turns = buildRenderTurns(effective, { includeHidden: true });
  const segmentsByTurn = new Map<string, ChatSegment[]>();

  for (const segment of effective) {
    const list = segmentsByTurn.get(segment.turnId) ?? [];
    list.push(segment);
    segmentsByTurn.set(segment.turnId, list);
  }

  for (const turn of turns) {
    const turnSegments = segmentsByTurn.get(turn.turnId) ?? [];

    if (turn.role === "user") {
      if (!turn.userText) continue;
      const imageAttachments = turnSegments.flatMap(getSegmentImageAttachments);
      const definitionState = getUserDefinitionState(turnSegments);
      // effective 已按 seqNo 排序，同一轮的 segment 保持该顺序，首个即锚点。
      const firstUserSegment = turnSegments.find((segment) => segment.segType === "user");
      history.push(
        withAnchor(
          {
            type: "human",
            role: "user",
            content: getUserModelContent(turnSegments) ?? turn.userText,
            ...(imageAttachments.length > 0 ? { image_attachments: imageAttachments } : {}),
            ...(definitionState ? { definition_state: definitionState } : {}),
            ...(hasLegacyWorktreeNote(turnSegments) ? { legacy_worktree_note: true } : {}),
          },
          firstUserSegment?.seqNo ?? turnSegments[0]?.seqNo,
        ),
      );
      continue;
    }

    history.push(...buildAssistantTurnEntries(turnSegments));
  }

  return trimHistoryToBudgetDetailed(
    [...prefix, ...withReissuedHead(history, summary)],
    historyCharBudget(contextWindow),
  );
}
