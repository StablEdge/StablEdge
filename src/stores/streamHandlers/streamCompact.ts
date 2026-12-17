/**
 * sidecar 压缩生命周期 SSE 事件 handler（问题 2 可观测化）。
 *
 * 压缩从「静默后台行为」升级为对话流里与思考/工具同级的任务卡片三态：
 *
 * - `compact_started` → 插入 `segType: "compact_status"`（status: running）
 *   的「正在压缩上下文…」进行中卡片；
 * - `compact`（成功）→ 移除过程段，把摘要写成一条 `segType: "summary"` 的
 *   segment（随既有 scheduleSave 落盘）。它承担两个职责：
 *   1. **可观测**：renderTurns 把它翻译成 compact_marker part，渲染完成态
 *      统计卡片（内部摘要正文不进入用户可见 UI）；
 *   2. **持久化**：historyBuilder 以最新 summary segment 为切点重建 history，
 *      使压缩跨轮生效（不再把已被压缩的轮次全量重发给 sidecar）。
 * - `compact_failed` → 过程段转 failed 态并展示失败原因。
 */
import type {
  ChatSegment,
  CompactStatusMetadata,
  CompactSummaryMetadata,
  RecoverableModelFailureMetadata,
} from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import { parseSkillRuntimeState } from "../../entities/chat/skillRuntime";
import { invokeCmd } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { logger } from "../../platform/log";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { sortSegments, getNextSeqNo } from "../renderTurns";
import type { StreamContext } from "./streamSegments";
import { useBackgroundCompactStore } from "../../features/background-compact/backgroundCompactStore";

/** 找到当前 turn 里仍处 running 态的压缩过程段（应只有一条）。 */
function findRunningStatusSeg(segs: ChatSegment[], turnId: string): ChatSegment | undefined {
  return segs.find(
    (seg) =>
      seg.segType === "compact_status" &&
      seg.turnId === turnId &&
      (seg.metadata as CompactStatusMetadata | undefined)?.status === "running",
  );
}

export function handleCompactStarted(evt: Record<string, unknown>, ctx: StreamContext) {
  const { threadId: tid, assistantTurnId } = ctx;
  // 退化为同步压缩：后台任务已被 sidecar 取消，提示条让位给阻塞卡片。
  useBackgroundCompactStore.getState().clear(tid);
  const metadata: CompactStatusMetadata = {
    status: "running",
    tokensBefore: Number(evt.tokens_before) || 0,
    messagesBefore: Number(evt.messages_before) || 0,
    contextWindow: Number(evt.context_window) || 0,
  };
  ctx.set((s: ChatState) => {
    const segs = s.segmentsByThread[tid] || [];
    if (findRunningStatusSeg(segs, assistantTurnId)) return {};
    const newSeg: ChatSegment = {
      id: `seg-${tid}-${Date.now()}-compact-status`,
      threadId: tid,
      turnId: assistantTurnId,
      seqNo: getNextSeqNo(segs),
      createdAt: Date.now(),
      role: "assistant",
      segType: "compact_status",
      content: "",
      metadata: { ...metadata },
    };
    return {
      segmentsByThread: {
        ...s.segmentsByThread,
        [tid]: sortSegments([...segs, newSeg]),
      },
    };
  });
}

export function handleCompactFailed(evt: Record<string, unknown>, ctx: StreamContext) {
  const { threadId: tid, assistantTurnId } = ctx;
  const reason = (evt.reason as string) || "";
  ctx.set((s: ChatState) => {
    const segs = s.segmentsByThread[tid] || [];
    const running = findRunningStatusSeg(segs, assistantTurnId);
    if (!running) return {};
    return {
      segmentsByThread: {
        ...s.segmentsByThread,
        [tid]: segs.map((seg) =>
          seg.id === running.id
            ? { ...seg, metadata: { ...(seg.metadata || {}), status: "failed", reason } }
            : seg,
        ),
      },
    };
  });
}

type CompactPersistenceFields = Pick<
  CompactSummaryMetadata,
  "reissueHead" | "reissueDefinitionState" | "activeSkills"
>;

/**
 * 压缩 payload 里随摘要持久化的字段（方案甲）：补发的 head 与它的 definitionState、压缩时已激活的技能。
 * 缺失或类型不对的字段不写，旧 sidecar 与不走分段管线的压缩都没有这些字段。
 */
export function compactPersistenceFields(evt: Record<string, unknown>): CompactPersistenceFields {
  const fields: CompactPersistenceFields = {};
  if (typeof evt.reissue_head === "string" && evt.reissue_head) {
    fields.reissueHead = evt.reissue_head;
    const state = evt.reissue_definition_state;
    if (state && typeof state === "object" && !Array.isArray(state)) {
      fields.reissueDefinitionState = state as Record<string, unknown>;
    }
  }
  if (Array.isArray(evt.active_skills)) {
    const skills = evt.active_skills.filter(
      (name): name is string => typeof name === "string" && name.length > 0,
    );
    if (skills.length > 0) fields.activeSkills = skills;
  }
  return fields;
}

/** `extra` 由后台换入传入（切点与标注），同步压缩不传。 */
export function handleCompact(
  evt: Record<string, unknown>,
  ctx: StreamContext,
  extra?: Pick<CompactSummaryMetadata, "coversThroughSeqNo" | "background" | "messagesRetained">,
) {
  const summaryText = (evt.summary_text as string) || "";
  if (!summaryText) return;

  const { threadId: tid, assistantTurnId } = ctx;
  const eventEpoch = Math.max(0, Number(evt.cache_epoch) || 0);
  if (eventEpoch < 1) {
    logger.warn(`忽略缺少权威 cache epoch 的 compact_done thread=${tid}`);
    return;
  }
  let persistedEpoch = eventEpoch;
  let applied = false;

  ctx.set((s: ChatState) => {
    const segs = s.segmentsByThread[tid] || [];
    if (
      segs.some(
        (segment) =>
          segment.turnId === assistantTurnId &&
          segment.segType === "summary" &&
          segment.content === summaryText,
      )
    ) {
      return {};
    }
    const currentEpoch = Math.max(
      1,
      (s.threads ?? []).find((thread) => thread.id === tid)?.cacheEpoch ?? 1,
    );
    // epoch 已由 Sidecar Coordinator 在 DAB 调用前计算并由 Host 原子持久化；
    // compact handler 只消费权威值，严禁再次自行 +1。
    persistedEpoch = Math.max(currentEpoch, eventEpoch);
    applied = true;
    const running = findRunningStatusSeg(segs, assistantTurnId);
    const runningMeta = running?.metadata as CompactStatusMetadata | undefined;
    const metadata: CompactSummaryMetadata = {
      tokensBefore: Number(evt.tokens_before) || 0,
      tokensAfter: Number(evt.tokens_after) || 0,
      messagesCompacted: Number(evt.messages_compacted) || 0,
      messagesBefore: runningMeta?.messagesBefore || 0,
      attachmentsText: (evt.attachments_text as string) || "",
      skillRuntimeState: parseSkillRuntimeState(evt.skill_runtime_state),
      cacheEpoch: persistedEpoch,
      ...compactPersistenceFields(evt),
      ...extra,
    };
    // 成功：移除过程段（完成态由 summary segment 接棒，避免双卡片）。
    const remaining = running ? segs.filter((seg) => seg.id !== running.id) : segs;
    const newSeg: ChatSegment = {
      id: `seg-${tid}-${Date.now()}-compact`,
      threadId: tid,
      turnId: assistantTurnId,
      // 接过进行中那一行的位置：压缩完成时其后可能已有新的输出，追加到末尾会让条目跳走。
      seqNo: running ? running.seqNo : getNextSeqNo(remaining),
      createdAt: Date.now(),
      role: "assistant",
      segType: "summary",
      content: summaryText,
      metadata: { ...metadata },
    };
    return {
      segmentsByThread: {
        ...s.segmentsByThread,
        [tid]: sortSegments([...remaining, newSeg]),
      },
      threads: (s.threads ?? []).map((thread) =>
        thread.id === tid
          ? { ...thread, cacheEpoch: persistedEpoch, historyTrimFingerprint: "" }
          : thread,
      ),
    };
  });
  if (!applied) return;
  void invokeCmd(CMD.THREAD_UPDATE, {
    request: {
      id: tid,
      cacheEpoch: persistedEpoch,
      historyTrimFingerprint: "",
    },
    scopeToken: ctx.scopeToken ?? requireAccountScopeToken(),
  }).catch((error) =>
    logger.warn(`compact cache epoch 持久化失败 thread=${tid} epoch=${persistedEpoch}:`, error),
  );
}

export function handleRecoverableModelFailure(evt: Record<string, unknown>, ctx: StreamContext) {
  if (evt.compacted !== true) return;
  const { threadId: tid, assistantTurnId } = ctx;
  const error =
    evt.error && typeof evt.error === "object" ? (evt.error as Record<string, unknown>) : {};
  const metadata: RecoverableModelFailureMetadata = {
    threadId: String(evt.thread_id || tid),
    modelKey: typeof evt.model_key === "string" && evt.model_key !== "auto" ? evt.model_key : "",
    source: String(evt.source || "agent"),
    compacted: true,
    errorType: String(error.type || "ModelError"),
    safeMessage: String(error.message || "模型服务暂时不可用"),
    recommendedActions: Array.isArray(evt.recommended_actions)
      ? evt.recommended_actions.map(String)
      : [],
  };
  ctx.set((s: ChatState) => {
    const segs = s.segmentsByThread[tid] || [];
    const duplicate = segs.some(
      (seg) => seg.turnId === assistantTurnId && seg.segType === "recoverable_model_failure",
    );
    if (duplicate) return {};
    const newSeg: ChatSegment = {
      id: `seg-${tid}-${Date.now()}-recoverable-model-failure`,
      threadId: tid,
      turnId: assistantTurnId,
      seqNo: getNextSeqNo(segs),
      createdAt: Date.now(),
      role: "assistant",
      segType: "recoverable_model_failure",
      content: "",
      metadata: { ...metadata },
    };
    return {
      segmentsByThread: {
        ...s.segmentsByThread,
        [tid]: sortSegments([...segs, newSeg]),
      },
    };
  });
}
