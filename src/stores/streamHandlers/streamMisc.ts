/**
 * P7-2 抽出：todo_update、ask_user_question、file_output 三类杂项事件。
 *
 * - `todo_update` 维护当前 turn 的 todo_list segment（聚合 worker 的 todo 状态）。
 * - `ask_user_question` 直接落 ask_question segment，回答由 hitlActions 推进。
 * - `thinking_blocks` 只落库不渲染，供下一轮重建历史时回挂。
 * - `file_output` 只消费 Host 已落库的标准记录，更新聊天卡片与全局列表缓存。
 */
import { invokeCmd } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { EVENT } from "../../platform/events";
import { emitUiEvent } from "../../platform/emit";
import { logger } from "../../platform/log";
import { notifyPendingQuestion } from "./streamNotifications";
import type {
  AgentFileOutput,
  ChatSegment,
  UserQuestionOption,
  UserQuestionSpec,
} from "../../entities/chat/types";
import {
  parseSkillRuntimeState,
  SKILL_RUNTIME_METADATA_KEY,
} from "../../entities/chat/skillRuntime";
import { agentOutputRowFromEvent } from "../../entities/agent-output/adapter";
import { normalizeTodoItems } from "../../entities/chat/planNormalize";
import { asId, asText, isRecord } from "../../shared/text/payloadText";
import { applyInputKindFields } from "./questionSpecKinds";
import { parseQuestionSource, QUESTION_SOURCE_META_KEY } from "../../entities/chat/questionSource";
import { publishArtifactOutput } from "../../features/agent-outputs/artifactNotifications";
import type { ChatState } from "../chatState";
import { sortSegments, getNextSeqNo } from "../renderTurns";
import {
  appendAssistantSegment,
  type StreamContext,
  type StreamLocalState,
} from "./streamSegments";
import { setThreadStatus, statusI18nRef } from "./streamStatus";

export { handleUsage } from "./streamUsage";

export function handleTodoUpdate(evt: Record<string, unknown>, ctx: StreamContext) {
  if (!Array.isArray(evt.todos)) return;
  const { threadId: tid, assistantTurnId } = ctx;
  const todos = normalizeTodoItems(evt.todos);
  ctx.set((s: ChatState) => {
    const segs = s.segmentsByThread[tid] || [];
    const existingSeg = segs.find(
      (seg) => seg.segType === "todo_list" && seg.turnId === assistantTurnId,
    );
    if (existingSeg) {
      return {
        segmentsByThread: {
          ...s.segmentsByThread,
          [tid]: segs.map((seg) =>
            seg.id === existingSeg.id
              ? { ...seg, metadata: { ...(seg.metadata || {}), todos } }
              : seg,
          ),
        },
      };
    }
    const newSeg: ChatSegment = {
      id: `seg-${tid}-${Date.now()}-todo`,
      threadId: tid,
      turnId: assistantTurnId,
      seqNo: getNextSeqNo(segs),
      createdAt: Date.now(),
      role: "assistant",
      segType: "todo_list",
      content: "",
      metadata: { todos },
    };
    return {
      segmentsByThread: {
        ...s.segmentsByThread,
        [tid]: sortSegments([...segs, newSeg]),
      },
    };
  });
}

/**
 * 模型回传的结构化思考块：只落库，不渲染。
 *
 * 运行态那轮它挂在内存里的 `AIMessage.additional_kwargs` 上，随请求原样回发；
 * 下一轮历史改由持久化段落重建，没存过它就凭空消失，`history_prefix_fingerprint`
 * 随之变化，sidecar 守卫轮转 cache epoch，整段 prompt cache 作废重建。所以这里
 * 按 `model_iteration_id` 存一份，供 `historyBuilder` 回挂给同一次迭代的 ai 消息。
 */
export function handleThinkingBlocks(
  evt: Record<string, unknown>,
  ctx: StreamContext,
  local: StreamLocalState,
) {
  const blocks = Array.isArray(evt.blocks) ? evt.blocks : [];
  if (!blocks.length) return;
  const { threadId: tid, assistantTurnId } = ctx;
  const iterationId =
    (typeof evt.model_iteration_id === "string" && evt.model_iteration_id) ||
    local.currentModelIterationId ||
    "";
  // 一次迭代只留一份：同 id 覆写，重复帧不会堆出多条段落。
  const segmentId = `seg-${assistantTurnId}-thinking-blocks-${iterationId || "legacy"}`;
  ctx.set((s: ChatState) => {
    const segs = s.segmentsByThread[tid] || [];
    const existing = segs.find((seg) => seg.id === segmentId);
    const content = JSON.stringify(blocks);
    if (existing) {
      return {
        segmentsByThread: {
          ...s.segmentsByThread,
          [tid]: segs.map((seg) => (seg.id === segmentId ? { ...seg, content } : seg)),
        },
      };
    }
    const next: ChatSegment = {
      id: segmentId,
      threadId: tid,
      turnId: assistantTurnId,
      seqNo: getNextSeqNo(segs),
      createdAt: Date.now(),
      role: "assistant",
      segType: "thinking_blocks",
      content,
      modelIterationId: iterationId || undefined,
    };
    return {
      segmentsByThread: {
        ...s.segmentsByThread,
        [tid]: sortSegments([...segs, next]),
      },
    };
  });
}

export function handleAskUserQuestion(evt: Record<string, unknown>, ctx: StreamContext) {
  const questionId = asId(evt.question_id);
  const question = asText(evt.question);
  const options = (Array.isArray(evt.options) ? evt.options : []) as UserQuestionOption[];
  const allowMultiple = !!evt.allow_multiple;
  const questions: UserQuestionSpec[] = Array.isArray(evt.questions)
    ? evt.questions
        .filter(isRecord)
        .map((item, index) => {
          const spec: UserQuestionSpec = {
            id: String(item.id ?? item.question_id ?? `q${index + 1}`),
            question: asText(item.question),
            options: Array.isArray(item.options)
              ? (item.options as UserQuestionOption[]).filter((option) => !!option?.label)
              : [],
            allowMultiple: Boolean(item.allow_multiple),
          };
          applyInputKindFields(spec, item);
          return spec;
        })
        .filter((item) => !!item.question)
    : [];
  const normalizedQuestions =
    questions.length > 0 ? questions : [{ id: "q1", question, options, allowMultiple }];
  appendAssistantSegment(ctx, "ask_question", "", {
    metadata: {
      questionId,
      question: normalizedQuestions[0]?.question ?? question,
      options: normalizedQuestions[0]?.options ?? options,
      allowMultiple: normalizedQuestions[0]?.allowMultiple ?? allowMultiple,
      questions: normalizedQuestions,
      timeoutSeconds: typeof evt.timeout_seconds === "number" ? evt.timeout_seconds : undefined,
      timeoutCategory: typeof evt.timeout_category === "string" ? evt.timeout_category : undefined,
      [QUESTION_SOURCE_META_KEY]: parseQuestionSource(evt),
    },
  });
  notifyPendingQuestion(ctx.threadId, questionId, normalizedQuestions[0]?.question ?? question);
}

/** 接收 Sidecar 已由 Host 原子持久化的权威 cache epoch。 */
export function handleCacheEpoch(evt: Record<string, unknown>, ctx: StreamContext) {
  const cacheEpoch = Math.floor(Number(evt.cache_epoch));
  if (!Number.isFinite(cacheEpoch) || cacheEpoch < 1) return;
  const contextMeta =
    evt.context_meta && typeof evt.context_meta === "object"
      ? (evt.context_meta as Record<string, unknown>)
      : {};
  const structureFingerprint =
    typeof contextMeta.structure_fingerprint === "string" ? contextMeta.structure_fingerprint : "";
  const scopeFingerprint =
    typeof contextMeta.scope_fingerprint === "string" ? contextMeta.scope_fingerprint : "";
  const modelConfigFingerprint =
    typeof contextMeta.model_config_fingerprint === "string"
      ? contextMeta.model_config_fingerprint
      : "";
  const { threadId } = ctx;
  const pendingBoundary = ctx.get().pendingModeBoundaryByThread[threadId];
  if (pendingBoundary && pendingBoundary.requestStreamId !== ctx.streamId) {
    logger.warn(
      `忽略非模式边界请求的 cache epoch thread=${threadId} expected_stream=${pendingBoundary.requestStreamId ?? "unbound"} actual_stream=${ctx.streamId ?? "unknown"}`,
    );
    return;
  }
  if (evt.persisted_before_llm === true) {
    if (
      pendingBoundary?.requestStreamId === ctx.streamId &&
      cacheEpoch !== pendingBoundary.baseCacheEpoch + 1
    ) {
      logger.warn(
        `模式边界权威 epoch 不符合单次 +1 契约 thread=${threadId} stream=${ctx.streamId}`,
      );
      return;
    }
    ctx.set((s: ChatState) => {
      const { [threadId]: _consumed, ...remainingBoundaries } = s.pendingModeBoundaryByThread;
      return {
        threads: s.threads.map((thread) =>
          thread.id === threadId
            ? {
                ...thread,
                cacheEpoch: Math.max(thread.cacheEpoch || 1, cacheEpoch),
                structureFingerprint: structureFingerprint || thread.structureFingerprint,
                scopeFingerprint: scopeFingerprint || thread.scopeFingerprint,
                modelConfigFingerprint: modelConfigFingerprint || thread.modelConfigFingerprint,
                cacheBoundaryPending: null,
              }
            : thread,
        ),
        pendingModeBoundaryByThread:
          pendingBoundary?.requestStreamId === ctx.streamId
            ? remainingBoundaries
            : s.pendingModeBoundaryByThread,
      };
    });
    return;
  }
  logger.warn(
    `忽略未由 Host 预持久化的 cache epoch thread=${threadId} epoch=${cacheEpoch} stream=${ctx.streamId ?? "unknown"}`,
  );
}

/** llm_retry 事件 source 取值（真源 `python/app/agent/constants.py` RETRY_SOURCE_*）。 */
export const RETRY_SOURCE = {
  AGENT: "agent",
  COMPACT: "compact",
  HARNESS: "harness",
  PLAN: "plan", // plan_stream 直接产出帧，按主回答文案显示
} as const;

/** 状态条延迟到 React/i18n 层翻译，store 不持有硬编码用户文案。 */
const HARNESS_RETRY_STATUS_TEXT = statusI18nRef("status.harnessRetry");
const LLM_RETRY_STATUS_KEY = "status.llmRetry";

/**
 * `llm_retry`（问题 1B 守护重试）：把重试进度透传到状态条（与 `status` 帧
 * 同一展示通道）。重试是过程性状态，恢复成功后被后续 status/token 自然覆盖；
 * 重试耗尽时 sidecar 发 error 帧走终止态，无需在此留持久记录。
 *
 * 按 `source` 分流（复盘见 docs/archive/review-logs/2026-06/2026-06-15-harness-...md）：harness 辅助节点
 * 的重试不是主回答失败，用克制的规划阶段文案，否则抖动会被渲染成主回答三次失败（harness 默认 0 次重试）。
 */
export function handleLlmRetry(evt: Record<string, unknown>, ctx: StreamContext) {
  if (evt.source === RETRY_SOURCE.HARNESS) {
    setThreadStatus(ctx, HARNESS_RETRY_STATUS_TEXT);
    return;
  }
  const attempt = Number(evt.attempt) || 0;
  const maxAttempts = Number(evt.max_attempts) || 0;
  if (attempt <= 0 || maxAttempts <= 0) return;
  setThreadStatus(ctx, statusI18nRef(LLM_RETRY_STATUS_KEY, attempt, maxAttempts));
}

/**
 * `skills_used`：本轮实际使用到的技能名（#chip 显式技能 ∪ `skill(load)` 加载
 * 的技能）。整批调用 `skill_db_record_usage_batch`，宿主在一次短事务里累加
 * `use_count`（本地 `skill_registry` 表的合并同步逻辑会保留计数不被后续同步清零），
 * 完成后广播 `SKILLS_CHANGED` 让技能管理页刷新读数。失败仅打日志，不阻塞流。
 */
export function handleSkillsUsed(evt: Record<string, unknown>) {
  const names = Array.isArray(evt.names)
    ? (evt.names as unknown[]).filter((n): n is string => typeof n === "string" && n.length > 0)
    : [];
  if (names.length === 0) return;
  void (async () => {
    try {
      await invokeCmd(CMD.SKILL_DB_RECORD_USAGE_BATCH, { names: [...new Set(names)] });
    } catch (e) {
      logger.warn("skill_db_record_usage_batch error:", e);
    }
    emitUiEvent(EVENT.UI.SKILLS_CHANGED, {}).catch(() => {});
  })();
}

export function handleSkillRuntimeState(evt: Record<string, unknown>, ctx: StreamContext) {
  const items = parseSkillRuntimeState(evt.items);
  const { threadId: tid, assistantTurnId } = ctx;
  ctx.set((state: ChatState) => {
    const segments = state.segmentsByThread[tid] || [];
    let updated = false;
    const next = segments.map((segment) => {
      // 本轮的摘要段也带一份技能运行态（压缩那一刻的）：换入后同轮又加载了技能时一并刷新，
      // 否则本轮没有 assistant_final（中止、模型故障恢复）时，下一轮会读到摘要里的旧状态。
      if (
        segment.turnId !== assistantTurnId ||
        (segment.segType !== "assistant_final" && segment.segType !== "summary")
      ) {
        return segment;
      }
      updated = true;
      return {
        ...segment,
        metadata: {
          ...(segment.metadata || {}),
          [SKILL_RUNTIME_METADATA_KEY]: items,
        },
      };
    });
    return updated ? { segmentsByThread: { ...state.segmentsByThread, [tid]: next } } : {};
  });
}

export function handleFileOutput(evt: Record<string, unknown>, ctx: StreamContext) {
  const { threadId: tid, assistantTurnId } = ctx;
  const row = agentOutputRowFromEvent(evt, tid, assistantTurnId);
  const fo: AgentFileOutput = {
    id: row?.id,
    file_name: asText(evt.file_name),
    stored_path: asId(evt.stored_path),
    file_size: (evt.file_size as number) || 0,
    mime_type: row?.mime_type,
    created_at: row?.created_at,
    turnId: row?.turn_id || assistantTurnId,
    title: asText(evt.title),
    description: asText(evt.description),
    source: asId(evt.source),
    primary: typeof evt.primary === "boolean" ? evt.primary : true,
  };
  ctx.set((s: ChatState) => {
    const existing = s.fileOutputsByThread[tid] || [];
    if (row && existing.some((item) => item.id === row.id)) return {};
    return {
      fileOutputsByThread: {
        ...s.fileOutputsByThread,
        [tid]: [...existing, fo],
      },
    };
  });
  if (row) publishArtifactOutput(row, { threadRunning: Boolean(ctx.get().streamingByThread[tid]) });
}
