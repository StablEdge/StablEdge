/**
 * 子代理过程实时流处理（P4 隐藏子线程）。
 *
 * sidecar 的 worker_* 帧（docs/events.md §2.1.1）按 `worker_id` 路由写入
 * 隐藏子线程 `subagent-{worker_id}` 的 segments（复用既有 segment 形状，
 * `buildRenderTurns` 零改动），右侧 sub_agent 标签页从 store 取流即天然实时：
 *
 * - `worker_spawned` → THREAD_CREATE(hidden) 建隐藏线程 + 首条 user segment
 *   （主 agent 下发的 task 全文）；
 * - `worker_thinking` / `worker_token` → thinking / assistant_final 增量合并；
 * - `worker_tool_start` / `worker_tool_result` → tool_call / tool_result 段；
 * - `worker_done` → 写终稿 segment + scheduleSave 落库。
 *
 * 主对话流里的 WorkerGroupCard 聚合视图仍由 `streamWorkers.ts` 维护，
 * 两者在 index.ts 的分发表里对同一事件顺序调用（职责分离：那边管主线程
 * 卡片状态机，这边管子线程实况落库）。
 */
import type { ChatSegment, SegmentType } from "../../entities/chat/types";
import { subagentThreadId } from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { sortSegments, getNextSeqNo, createSegment } from "../renderTurns";
import { takeThreadReleased } from "../chatHydrationGate";
import { scheduleStreamingSave } from "../chatPersistence";
import type { StreamContext } from "./streamSegments";
import { hydrateSubagentThread, reviveReleasedSubagentThread } from "./streamSubagentHydrate";
import { handleCompact, handleCompactFailed, handleCompactStarted } from "./streamCompact";
import { handleTodoUpdate, handleUsage } from "./streamMisc";
import { markSubagentEnded, spawnDialogFields, subagentRunTurnId } from "./streamSubagentDialog";
import { subagentToolResultThread } from "../../features/editor/disk-sync/subagentDiskSync";
import { noteWorkerSpawned } from "../../features/subagent-dialog/sessionLive";
import { findToolSegmentIndex } from "../dedupeToolSegments";
import { withExecuted } from "./toolSegmentMetadata";
import { subagentFrameThreadId } from "./streamSubagentTextBuffer";

/** 子线程内的 turn id：user（task 下发）与 assistant（执行实况，见 `subagentRunTurnId`）。 */
const SUB_TURN_TASK_SUFFIX = "-task";

/** 隐藏线程标题取 task 摘要的截断长度。 */
const SUB_THREAD_TITLE_MAX_CHARS = 40;

function workerIdOf(evt: Record<string, unknown>): string {
  return (typeof evt.worker_id === "string" && evt.worker_id) || "";
}

/** 子线程 id：复用实例时帧带 instance_thread_id，否则按 worker_id 派生。 */
const subThreadOf = subagentFrameThreadId;

export function childContext(
  evt: Record<string, unknown>,
  ctx: StreamContext,
): StreamContext | null {
  const workerId = workerIdOf(evt);
  if (!workerId) return null;
  const threadId = subThreadOf(evt, workerId);
  reviveReleasedSubagentThread(ctx, threadId);
  return {
    ...ctx,
    threadId,
    assistantTurnId: subagentRunTurnId(
      threadId,
      workerId,
      ctx.get().segmentsByThread[threadId] ?? [],
    ),
  };
}

export function handleSubagentCompactStarted(evt: Record<string, unknown>, ctx: StreamContext) {
  const child = childContext(evt, ctx);
  if (child) handleCompactStarted(evt, child);
}

export function handleSubagentCompactDone(evt: Record<string, unknown>, ctx: StreamContext) {
  const child = childContext(evt, ctx);
  if (child) handleCompact(evt, child);
}

export function handleSubagentCompactFailed(evt: Record<string, unknown>, ctx: StreamContext) {
  const child = childContext(evt, ctx);
  if (child) handleCompactFailed(evt, child);
}

export function handleSubagentUsage(evt: Record<string, unknown>, ctx: StreamContext) {
  const child = childContext(evt, ctx);
  if (child) handleUsage(evt, child);
}

/** worker_todo_update：子代理实况页里显示完整清单（子线程自己的 todo_list 段）。 */
export function handleSubagentTodoUpdate(evt: Record<string, unknown>, ctx: StreamContext) {
  const child = childContext(evt, ctx);
  if (!child) return;
  handleTodoUpdate(evt, child);
  const segments = ctx.get().segmentsByThread[child.threadId];
  if (segments?.length) scheduleStreamingSave(child.threadId, segments);
}

/** 向子线程追加 segment；同 segType 的 thinking / assistant_final 增量合并。 */
export function appendSubagentSegment(
  ctx: StreamContext,
  subTid: string,
  workerId: string,
  segType: SegmentType,
  contentChunk: string,
  extra: Partial<ChatSegment> = {},
) {
  reviveReleasedSubagentThread(ctx, subTid);
  ctx.set((s: ChatState) => {
    const current = s.segmentsByThread[subTid] || [];
    // 工具结果跟着它的调用走：工具执行期间到了插话、实况已另起回合时也要配得上。
    const paired =
      segType === "tool_result" && extra.toolCallId
        ? current.find((seg) => seg.segType === "tool_call" && seg.toolCallId === extra.toolCallId)
        : undefined;
    const turnId = paired?.turnId ?? subagentRunTurnId(subTid, workerId, current);
    // 同一调用的同类段已在（事件重发）：原位更新（帧带 metadata 时并入），不再追加第二份。
    const duplicate = findToolSegmentIndex(current, turnId, segType, extra.toolCallId);
    if (duplicate >= 0) {
      const meta = extra.metadata && {
        metadata: { ...current[duplicate].metadata, ...extra.metadata },
      };
      return {
        segmentsByThread: {
          ...s.segmentsByThread,
          [subTid]: current.map((seg, index) =>
            index === duplicate ? { ...seg, content: contentChunk, ...meta } : seg,
          ),
        },
      };
    }
    const last = current[current.length - 1];
    const mergeable =
      last &&
      last.turnId === turnId &&
      last.segType === segType &&
      !last.toolCallId &&
      (segType === "thinking" || segType === "assistant_final");
    if (mergeable) {
      return {
        segmentsByThread: {
          ...s.segmentsByThread,
          [subTid]: current.map((seg) =>
            seg.id === last.id ? { ...seg, content: seg.content + contentChunk } : seg,
          ),
        },
      };
    }
    const next = createSegment(
      subTid,
      turnId,
      getNextSeqNo(current),
      "assistant",
      segType,
      contentChunk,
      extra,
    );
    return {
      segmentsByThread: {
        ...s.segmentsByThread,
        [subTid]: sortSegments([...current, next]),
      },
    };
  });
  // 运行中节流落盘：主 agent 被中止时 worker_done 不一定送达，只靠终态保存会丢实况。
  const segments = ctx.get().segmentsByThread[subTid];
  if (segments?.length) scheduleStreamingSave(subTid, segments);
}

/** worker_spawned：建隐藏线程（落库）+ 初始化子线程 segments（task 为首条 user 段）。 */
export function handleSubagentSpawned(evt: Record<string, unknown>, ctx: StreamContext) {
  const workerId = workerIdOf(evt);
  if (!workerId) return;
  noteWorkerSpawned(workerId);
  const instanceThreadId =
    (typeof evt.instance_thread_id === "string" && evt.instance_thread_id) || "";
  const subTid = instanceThreadId || subagentThreadId(workerId);
  // 全量段已释放（只剩库里副本）：和复用实例线程一样先读回历史再放行保存。
  const reusesHistory = instanceThreadId.length > 0 || takeThreadReleased(subTid);
  const task = (typeof evt.task === "string" && evt.task) || "";
  const parentThreadId =
    (typeof evt.parent_thread_id === "string" && evt.parent_thread_id) || ctx.threadId;
  const parentThread = (ctx.get().threads || []).find((thread) => thread.id === parentThreadId);
  const workspaceUuid = parentThread?.workspaceUuid ?? null;

  const title =
    (typeof evt.title === "string" && evt.title) || task.slice(0, SUB_THREAD_TITLE_MAX_CHARS);

  // 隐藏线程落库：不进侧栏列表（thread.is_hidden=1），失败不阻断流式渲染
  // （store 内 segments 仍可实时查看，只是无持久化兜底）。
  invokeCmd(CMD.THREAD_CREATE, {
    id: subTid,
    title: title || "子代理任务",
    workspaceUuid,
    hidden: true,
    // 记下父对话：删父对话时宿主连带删掉这条隐藏线程。
    parentThreadId,
    scopeToken: ctx.scopeToken ?? requireAccountScopeToken(),
  }).catch((e) => logger.warn("subagent thread_create failed:", e));

  ctx.set((s: ChatState) => {
    const current = s.segmentsByThread[subTid] || [];
    const existing = s.subagentTabs?.[subTid];
    // 后台事件回放重发同一个 worker 的 spawned：保留之后帧已写下的状态，不退回 running。
    const replayed = existing?.workerId === workerId ? existing : undefined;
    const dialogFields = replayed?.phase ? {} : spawnDialogFields(evt);
    const taskTurnId = `${subTid}-${workerId}${SUB_TURN_TASK_SUFFIX}`;
    const shouldSeed =
      instanceThreadId.length > 0
        ? !current.some((segment) => segment.turnId === taskTurnId && segment.role === "user")
        : current.length === 0;
    const userSeg = createSegment(subTid, taskTurnId, getNextSeqNo(current), "user", "user", task);
    return {
      segmentsByThread: {
        ...s.segmentsByThread,
        [subTid]: shouldSeed ? sortSegments([...current, userSeg]) : current,
      },
      subagentTabs: {
        ...s.subagentTabs,
        [subTid]: {
          ...replayed,
          threadId: subTid,
          instanceId: (typeof evt.instance_id === "string" && evt.instance_id) || undefined,
          parentThreadId,
          workspaceUuid,
          title: title || "子代理任务",
          capability: (typeof evt.capability === "string" && evt.capability) || undefined,
          workerId,
          ...dialogFields,
        },
      },
    };
  });
  void hydrateSubagentThread(ctx, subTid, reusesHistory);
}

export function handleSubagentThinking(evt: Record<string, unknown>, ctx: StreamContext) {
  const workerId = workerIdOf(evt);
  const content = (typeof evt.content === "string" && evt.content) || "";
  if (!workerId || !content) return;
  appendSubagentSegment(ctx, subThreadOf(evt, workerId), workerId, "thinking", content);
}

export function handleSubagentToken(evt: Record<string, unknown>, ctx: StreamContext) {
  const workerId = workerIdOf(evt);
  const content = (typeof evt.content === "string" && evt.content) || "";
  if (!workerId || !content) return;
  appendSubagentSegment(ctx, subThreadOf(evt, workerId), workerId, "assistant_final", content);
}

export function handleSubagentToolStart(evt: Record<string, unknown>, ctx: StreamContext) {
  const workerId = workerIdOf(evt);
  if (!workerId) return;
  appendSubagentSegment(
    ctx,
    subThreadOf(evt, workerId),
    workerId,
    "tool_call",
    (typeof evt.input === "string" && evt.input) || "",
    {
      toolCallId: (typeof evt.call_id === "string" && evt.call_id) || "",
      toolName: (typeof evt.tool === "string" && evt.tool) || "",
    },
  );
}

export function handleSubagentToolResult(evt: Record<string, unknown>, ctx: StreamContext) {
  const workerId = workerIdOf(evt);
  if (!workerId) return;
  const metadata = withExecuted(undefined, evt); // 没执行的结果才有，卡片显示「未执行」
  appendSubagentSegment(
    ctx,
    subagentToolResultThread(evt, ctx, workerId), // 写盘结果顺带通知磁盘同步
    workerId,
    "tool_result",
    (typeof evt.output === "string" && evt.output) || "",
    {
      toolCallId: (typeof evt.call_id === "string" && evt.call_id) || "",
      toolName: (typeof evt.tool === "string" && evt.tool) || "",
      ...(metadata && { metadata }),
    },
  );
}

/** worker_done：写入 report_result 终稿段 + scheduleSave 把子线程落库。 */
export function handleSubagentDone(evt: Record<string, unknown>, ctx: StreamContext) {
  const workerId = workerIdOf(evt);
  if (!workerId) return;
  const subTid = subThreadOf(evt, workerId);
  const answer = (typeof evt.answer === "string" && evt.answer) || "";
  if (answer) appendSubagentSegment(ctx, subTid, workerId, "assistant_final", answer);
  const segments = ctx.get().segmentsByThread[subTid];
  if (segments?.length) ctx.scheduleSave(subTid, segments);
  markSubagentEnded(evt, ctx);
}
