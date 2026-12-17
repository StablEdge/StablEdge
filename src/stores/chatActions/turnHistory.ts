/**
 * 撤回 / 分支重发共用的历史操作：取消在途流、提交缓存边界并落盘截断后的历史、
 * 同步截断渲染页，以及按 turn 查用户片段与其后的可见回答。
 */
import { invokeCmd } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import type { ChatState } from "../chatState";
import { saveThreadSegmentsStrict } from "../chatSaveStrict";
import { requestAbortStream } from "./sendActions";
import { detachStream } from "./streamRecovery";
import { retireStream } from "../streamHandlers/retiredStreams";
import { flushStreamText } from "../streamHandlers/streamTextBuffer";
import { flushToolDelta } from "../streamHandlers/streamToolDeltaBuffer";
import { flushSubagentText } from "../streamHandlers/streamSubagentTextBuffer";
import { flushThreadSave } from "../chatPersistence";
import type {
  CacheBoundaryReason,
  ChatSegment,
  PendingCacheBoundary,
  SegmentType,
} from "../../entities/chat/types";
import { isCurrentAccountScopeToken, type AccountScopeToken } from "../../platform/accountScope";

const CANCEL_CONFIRMED_STATES: readonly string[] = ["cancelled", "cancel_pending_registration"];

/** 无需正文即算作"已有回答"的助手片段（结构化卡片）。 */
const STRUCTURAL_OUTPUT_TYPES: readonly SegmentType[] = [
  "worker_group",
  "todo_list",
  "ask_question",
];
/** 有非空正文才算作"已有回答"的助手片段。 */
const TEXTUAL_OUTPUT_TYPES: readonly SegmentType[] = [
  "thinking",
  "assistant_final",
  "tool_call",
  "tool_result",
  "tool_permission",
  "plan",
];

export function findUserSegment(segments: ChatSegment[], turnId: string): ChatSegment | undefined {
  return segments.find((s) => s.turnId === turnId && s.segType === "user");
}

/**
 * 判定这一轮之后是否有可见回答。未全量载入时完整段落里可能没有这一轮，改看渲染页
 * （渲染页是连续的尾页，用户片段在页里时其后的回答也都在页里）。
 * 两边都查不到时返回 `unknownAs`。
 */
export function hasVisibleOutputAfterTurn(
  state: ChatState,
  tid: string,
  turnId: string,
  unknownAs: boolean,
): boolean {
  const canonical = state.segmentsByThread[tid] || [];
  const pool = findUserSegment(canonical, turnId)
    ? canonical
    : [...(state.renderPagesByThread[tid]?.segments ?? []), ...canonical];
  const userSeg = findUserSegment(pool, turnId);
  if (!userSeg) return unknownAs;
  return pool.some(
    (s) =>
      s.seqNo > userSeg.seqNo &&
      s.role === "assistant" &&
      (STRUCTURAL_OUTPUT_TYPES.includes(s.segType) ||
        (s.content.trim().length > 0 && TEXTUAL_OUTPUT_TYPES.includes(s.segType))),
  );
}

/** 渲染页与完整段落合并后才上屏：只截完整段落，页里那份还会把删掉的消息带回来。 */
export function truncateRenderPage(
  s: ChatState,
  tid: string,
  keep: (segment: ChatSegment) => boolean,
): Partial<ChatState> {
  const page = s.renderPagesByThread[tid];
  if (!page) return {};
  const segments = page.segments.filter(keep);
  if (segments.length === page.segments.length) return {};
  return {
    renderPagesByThread: {
      ...s.renderPagesByThread,
      [tid]: {
        ...page,
        segments,
        maxSeqNo: segments.length > 0 ? Math.max(...segments.map((seg) => seg.seqNo)) : null,
        totalCount: Math.max(0, page.totalCount - (page.segments.length - segments.length)),
      },
    },
  };
}

/**
 * 确认该对话没有仍在生成的流。前端已知 `knownStreamId` 时直接按它取消：发送时它先于 Host
 * 登记就已生成，Host 尚未登记时会建 tombstone（`cancel_pending_registration`），随后的登记
 * 直接作废；只按 thread 查 Host 会在这个窗口里查不到流而漏发取消。
 */
export async function confirmThreadCancellation(
  threadId: string,
  knownStreamId?: string,
): Promise<void> {
  const streamId =
    knownStreamId ||
    (await invokeCmd(CMD.AGENT_ACTIVE_STREAMS)).find((stream) => stream.thread_id === threadId)
      ?.stream_id;
  if (!streamId) return;
  const result = await requestAbortStream(streamId, threadId);
  if (!result.accepted || !CANCEL_CONFIRMED_STATES.includes(result.final_state)) {
    throw new Error(`Host 未确认流已停止（${result.final_state}）`);
  }
}

/**
 * Host 确认取消后让这条流彻底停止写入：退役（分发入口丢弃迟到帧）、拆监听，
 * 把合帧缓冲写进内存（随后随截断一起删掉），再把节流 / 防抖落盘全部排空。
 * 不排空时尾随落盘会晚于截断写库，把被撤回的一轮写回数据库。
 */
export async function quiesceCancelledStream(
  threadId: string,
  streamId: string,
  segmentsOf: () => ChatSegment[],
): Promise<void> {
  retireStream(streamId);
  detachStream(streamId);
  flushStreamText(threadId);
  flushToolDelta(threadId);
  flushSubagentText(threadId);
  await flushThreadSave(threadId, segmentsOf());
}

async function authoritativeCacheEpoch(threadId: string, localEpoch: number): Promise<number> {
  const rows = await invokeCmd(CMD.THREAD_LIST);
  const row = rows.find((item) => item.id === threadId);
  if (!row) {
    throw new Error(`无法读取会话的权威缓存阶段 thread=${threadId}`);
  }
  return Math.max(1, localEpoch, Number(row.cache_epoch) || 1);
}

export async function commitHistoryBoundary(
  threadId: string,
  segments: ChatSegment[],
  baseCacheEpoch: number,
  reason: Exclude<CacheBoundaryReason, "mode_switch">,
  scopeToken: AccountScopeToken,
): Promise<{ cacheEpoch: number; boundary: PendingCacheBoundary }> {
  // SSE 的 cache_epoch 帧可能已在 Host 原子落盘、但前端 store 尚未消费。
  // 编辑重发/撤回必须先读取 Host truth，不能拿陈旧 UI epoch 创建 pending，
  // 否则下一次 Sidecar commit 会报 expected N, stored N+1。
  const authoritativeEpoch = await authoritativeCacheEpoch(threadId, baseCacheEpoch);
  if (!isCurrentAccountScopeToken(scopeToken)) throw new Error("SCOPE_STALE");
  const boundary: PendingCacheBoundary = { reason, baseCacheEpoch: authoritativeEpoch };
  // 先落可恢复 pending，再写截断历史；epoch 由下一次 LLM 调用前的 Sidecar
  // Coordinator 原子提交，避免前端和 Agent 各自维护 +1。
  await invokeCmd(CMD.THREAD_UPDATE, {
    request: {
      id: threadId,
      cacheMetadata: { cache_boundary_pending: JSON.stringify(boundary) },
      structureFingerprint: "",
      historyTrimFingerprint: "",
    },
    scopeToken,
  });
  // 走增量：只删回退点之后的段，并更新增量基线，重发时那次保存也还是增量（见 chatSaveStrict）。
  await saveThreadSegmentsStrict(threadId, segments, scopeToken);
  return { cacheEpoch: authoritativeEpoch, boundary };
}
