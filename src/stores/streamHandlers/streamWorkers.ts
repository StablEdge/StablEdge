/**
 * P7-2 抽出：worker_spawned / worker_done 事件的处理函数。
 *
 * 把同 turn 内多个 worker 聚合到一段 `worker_group` segment 上，状态机由
 * `WorkerGroupData.workers` 数组承载；`allDone` 在最后一条 worker 收尾时
 * 翻为 true，UI 据此切换到聚合视图。
 */
import type { ChatSegment } from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import type { WorkerGroupData, WorkerInfo } from "../../entities/chat/types";
import { parseSubagentTier } from "../../entities/chat/types";
import { workerGroupOf } from "../../entities/chat/workerGroupGuard";
import { normalizeTodoItems } from "../../entities/chat/planNormalize";
import { asId, asText } from "../../shared/text/payloadText";
import type { StreamContext } from "./streamSegments";
import { getNextSeqNo, sortSegments } from "../renderTurns";
import { isTurnOfStream } from "../../entities/chat/userSteer";
import { SUBAGENT_SOURCE_USER, spawnDialogFields, stateDialogPatch } from "./streamSubagentDialog";
import { logger } from "../../platform/log";

/** worker_state.phase（跨进程契约，sidecar `WORKER_PHASE_QUEUED`）。 */
export const WORKER_PHASE_QUEUED = "queued";
/** worker_state.phase：可写子代理在准备沙箱（非 git 项目先拍快照），sidecar `PHASE_SNAPSHOTTING`。 */
export const WORKER_PHASE_SNAPSHOTTING = "snapshotting";

const EMPTY_WORKER_GROUP: WorkerGroupData = { workers: [], allDone: false };

function isWorkerGroup(seg: ChatSegment): boolean {
  return seg.segType === "worker_group";
}

function hasWorker(seg: ChatSegment, workerId: string): boolean {
  const wg = workerGroupOf(seg.metadata);
  return !!workerId && isWorkerGroup(seg) && !!wg?.workers.some((w) => w.id === workerId);
}

/** 含该 worker 的最后一张卡片；`scope` 收窄可选范围。 */
function findWorkerCard(
  segments: readonly ChatSegment[],
  workerId: string,
  scope: (seg: ChatSegment) => boolean = () => true,
): ChatSegment | undefined {
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    if (hasWorker(segments[i], workerId) && scope(segments[i])) return segments[i];
  }
  return undefined;
}

/**
 * 派生 / 重派落在哪张卡片：本条流里已有这个 worker 的卡片就原地更新（插话把回合换成
 * `-run-N` 后同一个 worker 不长第二张卡片），否则落在当前回合的卡片。
 */
function spawnTargetCard(
  segments: readonly ChatSegment[],
  workerId: string,
  ctx: StreamContext,
): ChatSegment | undefined {
  const root = ctx.rootAssistantTurnId ?? ctx.assistantTurnId;
  const owned = findWorkerCard(segments, workerId, (seg) => isTurnOfStream(seg.turnId, root));
  return owned ?? segments.find((seg) => isWorkerGroup(seg) && seg.turnId === ctx.assistantTurnId);
}

export function handleWorkerSpawned(evt: Record<string, unknown>, ctx: StreamContext) {
  // 用户在子代理标签页里续聊的一轮只进子线程，不在主对话里长出一张卡片。
  if (evt.source === SUBAGENT_SOURCE_USER) return;
  const { threadId: tid, assistantTurnId } = ctx;
  const dialogFields = spawnDialogFields(evt);
  // 帧字段类型不可信（前端空值审查 B2）：标识用 asId，显示文本用 asText。
  const workerId = asId(evt.worker_id);
  const workerTitle = asText(evt.title);
  const workerTask = asText(evt.task);
  const agentName = asId(evt.agent_name);
  const modelKey = asId(evt.model_key);
  const tier = parseSubagentTier(evt.tier);
  const instanceId = asId(evt.instance_id);
  const instanceThreadId = asId(evt.instance_thread_id);
  const parentThreadId = asId(evt.parent_thread_id) || tid;
  const capability = asId(evt.capability);
  const contextFork = evt.context_fork === true;
  const branch = typeof evt.branch === "string" && evt.branch ? evt.branch : undefined;

  ctx.set((s: ChatState) => {
    const current = s.segmentsByThread[tid] || [];
    const existingWg = spawnTargetCard(current, workerId, ctx);
    if (!existingWg) {
      const newWorker: WorkerInfo = {
        id: workerId,
        title: workerTitle,
        task: workerTask,
        modelKey,
        tier,
        instanceId,
        instanceThreadId,
        parentThreadId,
        capability,
        contextFork,
        branch,
        status: "running",
        ...dialogFields,
      };
      const newSeg: ChatSegment = {
        id: `seg-wg-${Date.now()}`,
        threadId: tid,
        turnId: assistantTurnId,
        role: "assistant",
        segType: "worker_group",
        content: "",
        seqNo: getNextSeqNo(current),
        createdAt: Date.now(),
        metadata: {
          workerGroup: { workers: [newWorker], allDone: false } as WorkerGroupData,
          agentName,
        },
      };
      return {
        segmentsByThread: {
          ...s.segmentsByThread,
          [tid]: sortSegments([...current, newSeg]),
        },
      };
    }
    return {
      segmentsByThread: {
        ...s.segmentsByThread,
        [tid]: current.map((seg) => {
          if (seg !== existingWg) return seg;
          const wg = workerGroupOf(seg.metadata) ?? EMPTY_WORKER_GROUP;
          const exists = wg.workers.some((w) => w.id === workerId);
          const nextWorkers = exists
            ? wg.workers.map((w) =>
                w.id === workerId
                  ? {
                      ...w,
                      status: "running" as const,
                      task: workerTask,
                      modelKey: modelKey || w.modelKey,
                      tier: tier ?? w.tier,
                      instanceId: instanceId || w.instanceId,
                      instanceThreadId: instanceThreadId || w.instanceThreadId,
                      parentThreadId: parentThreadId || w.parentThreadId,
                      capability: capability || w.capability,
                      contextFork,
                      branch: branch ?? w.branch,
                      ...dialogFields,
                    }
                  : w,
              )
            : [
                ...wg.workers,
                {
                  id: workerId,
                  title: workerTitle,
                  task: workerTask,
                  modelKey,
                  tier,
                  instanceId,
                  instanceThreadId,
                  parentThreadId,
                  capability,
                  contextFork,
                  branch,
                  status: "running" as const,
                  ...dialogFields,
                },
              ];
          return {
            ...seg,
            metadata: { ...(seg.metadata || {}), workerGroup: { ...wg, workers: nextWorkers } },
          };
        }),
      },
    };
  });
}

/**
 * worker_todo_update：子代理自己的清单挂到它那一行卡片上。按 worker id 找卡片而不是按当前回合，
 * 后台子代理的帧到达时派它的那一轮早已结束。
 */
export function handleWorkerTodoUpdate(evt: Record<string, unknown>, ctx: StreamContext) {
  const workerId = asId(evt.worker_id);
  if (!workerId || !Array.isArray(evt.todos)) return;
  patchWorker(ctx, workerId, { todos: normalizeTodoItems(evt.todos) });
}

/**
 * worker_state：可写子代理在等沙箱槽位（phase=queued，带排队位置）或拿到槽位开跑（phase=running）。
 * 排队期间状态仍是 running（可以中止），卡片按 queuePosition 显示「排队中」。
 * 对话相关的帧（等主 Agent 回答 / 已回答 / 已交付可续聊）见 `streamSubagentDialog.stateDialogPatch`。
 */
export function handleWorkerState(evt: Record<string, unknown>, ctx: StreamContext) {
  const workerId = asId(evt.worker_id);
  if (!workerId) return;
  const queued = evt.phase === WORKER_PHASE_QUEUED && typeof evt.position === "number";
  const branch = typeof evt.branch === "string" && evt.branch ? evt.branch : undefined;
  patchWorker(ctx, workerId, {
    queuePosition: queued ? (evt.position as number) : undefined,
    preparing: evt.phase === WORKER_PHASE_SNAPSHOTTING ? true : undefined,
    ...(branch ? { branch } : {}),
    ...stateDialogPatch(evt),
  });
}

/** 按 worker id 改它那一行卡片（不限当前回合：后台子代理的帧到达时派它的那一轮早已结束）。 */
export function patchWorker(ctx: StreamContext, workerId: string, patch: Partial<WorkerInfo>) {
  const tid = ctx.threadId;
  ctx.set((s: ChatState) => {
    const current = s.segmentsByThread[tid];
    if (!current) return {};
    let changed = false;
    const next = current.map((seg) => {
      if (seg.segType !== "worker_group") return seg;
      const wg = workerGroupOf(seg.metadata);
      if (!wg?.workers.some((w) => w.id === workerId)) return seg;
      changed = true;
      const workers = wg.workers.map((w) => (w.id === workerId ? { ...w, ...patch } : w));
      return { ...seg, metadata: { ...(seg.metadata || {}), workerGroup: { ...wg, workers } } };
    });
    return changed ? { segmentsByThread: { ...s.segmentsByThread, [tid]: next } } : {};
  });
}

export function handleWorkerDone(evt: Record<string, unknown>, ctx: StreamContext) {
  const { threadId: tid, assistantTurnId } = ctx;
  const workerId = asId(evt.worker_id);
  const success = evt.success !== false;
  const status: WorkerInfo["status"] =
    evt.cancelled === true ? "cancelled" : success ? "done" : "error";
  const modelKey = asId(evt.model_key);

  ctx.set((s: ChatState) => {
    const current = s.segmentsByThread[tid] || [];
    // 先按 worker id：插话后回合已换成 `-run-N`，插话前派出的 worker 仍在旧回合的卡片上。
    const target =
      findWorkerCard(current, workerId) ??
      current.find((seg) => isWorkerGroup(seg) && seg.turnId === assistantTurnId);
    if (!target) {
      // 这帧落不到任何卡片上：卡片会一直停在运行中，只能靠停止 / 存活对账收尾。
      logger.warn(
        `[worker] worker_done 找不到卡片 thread=${tid} worker=${workerId} turn=${assistantTurnId} status=${status} hydrated=${Boolean(s.segmentsByThread[tid])}`,
      );
      return {};
    }
    return {
      segmentsByThread: {
        ...s.segmentsByThread,
        [tid]: current.map((seg) => {
          if (seg !== target) return seg;
          const wg = workerGroupOf(seg.metadata) ?? EMPTY_WORKER_GROUP;
          const nextWorkers = wg.workers.map((w) =>
            w.id === workerId
              ? {
                  ...w,
                  status,
                  answer: asText(evt.answer),
                  modelKey: modelKey || w.modelKey,
                  preparing: undefined,
                  // 这一轮结束：问题作废；已挂起（idle 先到、重复的 done 后到）的不降级。
                  ...(w.phase && w.phase !== "idle" ? { phase: "ended" as const } : {}),
                  question: undefined,
                  ...(evt.asks_lead === true ? { asksLead: true } : {}),
                }
              : w,
          );
          const allDone = nextWorkers.every(
            (w) => w.status === "done" || w.status === "error" || w.status === "cancelled",
          );
          return {
            ...seg,
            metadata: { ...(seg.metadata || {}), workerGroup: { workers: nextWorkers, allDone } },
          };
        }),
      },
    };
  });
}
