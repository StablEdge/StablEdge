import type { ChatSegment, RenderTurn, TodoItem, WorkerGroupData } from "../entities/chat/types";
import { getSegmentPlan } from "./planHelpers";
import { sortSegments } from "./renderTurnsSegments";
import { applyToolCallSegment, applyToolResultSegment } from "./renderTurnsToolPairing";
import {
  askQuestionPart,
  compactMarkerPart,
  compactStatusPart,
  harnessSummaryPart,
  recoverableModelFailurePart,
  taskDraftPart,
  toolPermissionPart,
} from "./renderTurnsMetaParts";
import { linkFailedToolCalls, suppressDelegationToolCards } from "./renderTurnsToolCards";
import * as failover from "../features/chat/model-failover/failoverParts";
import { mergeUserSegment } from "../features/chat/system-turn/userSegmentProjection";
import {
  artifactImagePart,
  isArtifactImageSegment,
} from "../features/chat/artifact-image/artifactImageSegment";
import {
  hasRedactedThinking,
  parseThinkingBlocks,
  THINKING_BLOCKS_SEG_TYPE,
  THINKING_REDACTED_PART_TYPE,
} from "../entities/chat/thinkingBlocks";

export {
  createSegment,
  getNextSeqNo,
  getToolCallSegmentId,
  sortSegments,
} from "./renderTurnsSegments";
export { mergeRenderToolCall } from "./renderTurnsToolPairing";

const TURN_ENDED_AT_META = "endedAt";

function getSegmentEndedAt(segment: ChatSegment): number {
  const endedAt = segment.metadata?.[TURN_ENDED_AT_META];
  return typeof endedAt === "number" ? endedAt : segment.createdAt;
}

/**
 * @param includeHidden 是否纳入隐藏段落（`metadata.hidden`）。
 *
 * 隐藏工具（`ask_user` / `artifact_report`…）自带专属卡片，通用工具卡会与之重复，
 * 所以渲染默认跳过。但它们照常落库，且**必须**参与历史重建：少了这一对
 * call/result，重建出的消息序列就比运行态短，其后每一条都对不上，守卫会轮转
 * cache epoch 让整段 prompt cache 作废重建。历史侧因此显式传 true——否则一轮里
 * 若只有隐藏段落，整轮都会从历史里消失。
 *
 * 例外：`artifact_report` 登记成功的图片在结果段位置投影成就地出图的 part（不是通用工具卡）。
 * 只在渲染侧这样做；`includeHidden` 时仍按工具调用原样回挂，历史序列不变。
 */
export function buildRenderTurns(
  segments: ChatSegment[],
  { includeHidden = false }: { includeHidden?: boolean } = {},
): RenderTurn[] {
  const turns = new Map<string, RenderTurn>();

  for (const segment of sortSegments(segments)) {
    if (segment.role !== "user" && segment.role !== "assistant") continue;
    const skipHidden = segment.metadata?.hidden === true && !includeHidden;
    const artifactPart = skipHidden ? artifactImagePart(segment) : null;
    if (skipHidden && !artifactPart) continue;

    // 归并键带上角色：一个 turn 的 role 取它第一条 segment 的角色，若问与答共用同一个
    // turn id，整轮会被判成 user turn，assistant 正文虽在库里却渲染不出来。桌面端写入
    // 侧本就一轮两个 id（`turn-user-*` / `turn-assistant-*`），加上角色只是让这条约定
    // 被破坏时也还能显示——宿主写库（渠道对话）踩过一次。
    const key = `${segment.turnId}:${segment.role}`;
    const existing = turns.get(key) ?? {
      turnId: segment.turnId,
      role: segment.role as "user" | "assistant",
      createdAt: segment.createdAt,
      endedAt: segment.createdAt,
      parts: [],
      toolCalls: [],
    };

    existing.createdAt = Math.min(existing.createdAt, segment.createdAt);
    existing.endedAt = Math.max(existing.endedAt, getSegmentEndedAt(segment));

    if (artifactPart) {
      existing.parts.push(artifactPart);
      turns.set(key, existing);
      continue;
    }
    if (segment.role === "user" && segment.segType === "user") mergeUserSegment(existing, segment);

    if (segment.role === "assistant") {
      // 发送时写在 assistant 占位段上；占位段可能被首个事件改成思考或工具段，所以不限段类型。
      const turnModelKey = segment.metadata?.modelKey;
      if (
        !existing.modelKey &&
        typeof turnModelKey === "string" &&
        turnModelKey &&
        turnModelKey !== "auto"
      ) {
        existing.modelKey = turnModelKey;
      }
      existing.respondedModelKey = failover.respondedModelOf(segment) || existing.respondedModelKey;
      const noticePart = failover.failoverNoticePart(segment);
      if (segment.segType === "thinking") {
        existing.thinking = `${existing.thinking ?? ""}${segment.content}`;
        const lastPart = existing.parts[existing.parts.length - 1];
        if (lastPart && lastPart.type === "thinking") {
          lastPart.content += segment.content;
        } else {
          existing.parts.push({
            type: "thinking",
            content: segment.content,
            seqNo: segment.seqNo,
          });
        }
      } else if (segment.segType === THINKING_BLOCKS_SEG_TYPE) {
        // 签名思考块只为回放落库；仅当其中有被隐藏的思考时给一个占位 part。
        // 仅签名块（thinking 为空 / 缺省）没有可展示内容，不生成 part，也就不会画空思考框。
        if (hasRedactedThinking(parseThinkingBlocks(segment.content))) {
          existing.parts.push({ type: THINKING_REDACTED_PART_TYPE, seqNo: segment.seqNo });
        }
      } else if (segment.segType === "assistant_final") {
        if (!segment.content) {
          turns.set(key, existing);
          continue;
        }
        existing.finalText = `${existing.finalText ?? ""}${segment.content}`;
        const lastPart = existing.parts[existing.parts.length - 1];
        if (lastPart && lastPart.type === "output") {
          lastPart.content += segment.content;
        } else {
          existing.parts.push({
            type: "output",
            content: segment.content,
            seqNo: segment.seqNo,
            segmentId: segment.id,
          });
        }
      } else if (segment.segType === "plan") {
        const plan = getSegmentPlan(segment);
        if (!plan) {
          turns.set(key, existing);
          continue;
        }
        const existingPlanIndex = existing.parts.findIndex((part) => part.type === "plan");
        if (existingPlanIndex >= 0) {
          existing.parts[existingPlanIndex] = {
            type: "plan",
            seqNo: segment.seqNo,
            plan,
          };
        } else {
          existing.parts.push({
            type: "plan",
            seqNo: segment.seqNo,
            plan,
          });
        }
        existing.finalText = segment.content || existing.finalText;
      } else if (segment.segType === "worker_group") {
        const workerGroup = (segment.metadata?.workerGroup ?? {
          workers: [],
          allDone: false,
        }) as WorkerGroupData;
        const existingWgIndex = existing.parts.findIndex((p) => p.type === "worker_group");
        if (existingWgIndex >= 0) {
          existing.parts[existingWgIndex] = {
            type: "worker_group",
            seqNo: segment.seqNo,
            workerGroup,
          };
        } else {
          existing.parts.push({ type: "worker_group", seqNo: segment.seqNo, workerGroup });
        }
      } else if (segment.segType === "tool_permission") {
        existing.parts.push(toolPermissionPart(segment));
      } else if (segment.segType === "summary") {
        existing.parts.push(compactMarkerPart(segment));
      } else if (segment.segType === "compact_status") {
        existing.parts.push(compactStatusPart(segment));
      } else if (segment.segType === "recoverable_model_failure") {
        existing.parts.push(recoverableModelFailurePart(segment));
      } else if (noticePart) {
        existing.parts.push(noticePart);
      } else if (segment.segType === "harness_summary") {
        existing.parts.push(harnessSummaryPart(segment));
      } else if (segment.segType === "task_draft") {
        existing.parts.push(taskDraftPart(segment));
      } else if (segment.segType === "todo_list") {
        const todos = (segment.metadata?.todos ?? []) as TodoItem[];
        const existingIdx = existing.parts.findIndex((p) => p.type === "todo_list");
        if (existingIdx >= 0) {
          existing.parts[existingIdx] = { type: "todo_list", seqNo: segment.seqNo, todos };
        } else {
          existing.parts.push({ type: "todo_list", seqNo: segment.seqNo, todos });
        }
      } else if (segment.segType === "ask_question") {
        existing.parts.push(askQuestionPart(segment));
      } else if (segment.segType === "tool_call") {
        applyToolCallSegment(existing, segment);
      } else if (segment.segType === "tool_result") {
        applyToolResultSegment(existing, segment);
      }
    }

    turns.set(key, existing);
  }

  return [...turns.values()]
    .map((turn) => {
      const sorted: RenderTurn = {
        ...turn,
        parts: [...turn.parts].sort((a, b) => a.seqNo - b.seqNo),
      };
      suppressDelegationToolCards(sorted);
      linkFailedToolCalls(sorted);
      return sorted;
    })
    .sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * 流式更新通常只替换当前 turn 的 segment；历史 segment 对象保持引用稳定。
 * 完整协议归并后把未变化分组对应的旧 RenderTurn 引用放回结果，使 memo 化的
 * Markdown / 工具卡子树可以跳过历史消息重渲染。
 */
export function reuseUnchangedRenderTurns(
  previousSegments: ChatSegment[],
  previousTurns: RenderTurn[],
  nextSegments: ChatSegment[],
  nextTurns: RenderTurn[],
): RenderTurn[] {
  const group = (segments: ChatSegment[]) => {
    const groups = new Map<string, ChatSegment[]>();
    for (const segment of segments) {
      if (segment.role !== "user" && segment.role !== "assistant") continue;
      if (segment.metadata?.hidden === true && !isArtifactImageSegment(segment)) continue;
      const key = `${segment.turnId}:${segment.role}`;
      const values = groups.get(key) ?? [];
      values.push(segment);
      groups.set(key, values);
    }
    return groups;
  };
  const previousGroups = group(previousSegments);
  const nextGroups = group(nextSegments);
  const previousByKey = new Map<string, RenderTurn>(
    previousTurns.map((turn) => [`${turn.turnId}:${turn.role}`, turn] as const),
  );

  return nextTurns.map((turn) => {
    const key = `${turn.turnId}:${turn.role}`;
    const before = previousGroups.get(key);
    const after = nextGroups.get(key);
    const previous = previousByKey.get(key);
    if (!before || !after || !previous || before.length !== after.length) return turn;
    return before.every((segment, index) => segment === after[index]) ? previous : turn;
  });
}

/** 变化区间（`from` 起）里的对话段同属一个 turn 时返回它；逐段比较字段，不拼键字符串。 */
function singleChangedTurn(
  previousSegments: ChatSegment[],
  nextSegments: ChatSegment[],
  from: number,
): { turnId: string; role: ChatSegment["role"] } | null {
  let found: { turnId: string; role: ChatSegment["role"] } | null = null;
  for (const segments of [previousSegments, nextSegments]) {
    for (let i = from; i < segments.length; i += 1) {
      const segment = segments[i];
      if (segment.role !== "user" && segment.role !== "assistant") continue;
      if (!found) found = { turnId: segment.turnId, role: segment.role };
      else if (segment.turnId !== found.turnId || segment.role !== found.role) return null;
    }
  }
  return found;
}

/**
 * 常见流式路径只替换或追加最后一个 turn 的 segment。该路径仅重建受影响 turn；
 * 删除、重排、跨 turn 修正等结构变化自动回退到完整构造。
 */
export function buildRenderTurnsIncremental(
  previousSegments: ChatSegment[],
  previousTurns: RenderTurn[],
  nextSegments: ChatSegment[],
): RenderTurn[] {
  let firstChanged = 0;
  const sharedLength = Math.min(previousSegments.length, nextSegments.length);
  while (
    firstChanged < sharedLength &&
    previousSegments[firstChanged] === nextSegments[firstChanged]
  ) {
    firstChanged += 1;
  }
  if (firstChanged === previousSegments.length && firstChanged === nextSegments.length) {
    return previousTurns;
  }

  const changed = singleChangedTurn(previousSegments, nextSegments, firstChanged);
  if (!changed) {
    return reuseUnchangedRenderTurns(
      previousSegments,
      previousTurns,
      nextSegments,
      buildRenderTurns(nextSegments),
    );
  }

  const isChanged = (turnId: string, role: string) =>
    turnId === changed.turnId && role === changed.role;
  const changedSegments = nextSegments.filter((segment) => isChanged(segment.turnId, segment.role));
  const [rebuilt] = buildRenderTurns(changedSegments);
  if (!rebuilt) {
    return buildRenderTurns(nextSegments);
  }
  const turns = previousTurns.slice();
  let index = turns.length - 1;
  while (index >= 0 && !isChanged(turns[index].turnId, turns[index].role)) index -= 1;
  if (index >= 0) turns[index] = rebuilt;
  else turns.push(rebuilt);
  for (let i = 1; i < turns.length; i += 1) {
    if (turns[i - 1].createdAt > turns[i].createdAt) {
      return turns.sort((left, right) => left.createdAt - right.createdAt);
    }
  }
  return turns;
}
