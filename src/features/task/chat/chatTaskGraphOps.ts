/**
 * 对话主消息流的 `task_graph_op` 处理：无画布执行 builder 改图操作。
 *
 * 与任务画布内的 `TaskBuilderBridge` 同一套纯函数（`applyTaskGraphOperation`），
 * 区别只在状态落点——这里写回当前轮该任务的 `task_draft` segment。对话页一个会话
 * 可管理多个任务（task_list / task_new / task_open），graph_* 作用于当前任务。
 * sidecar 逐个等待操作结果，因此同一线程的操作天然串行。
 */
import type { ChatSegment } from "../../../entities/chat/types";
import type { WorkflowNodeData } from "../../../types/workflow";
import { tTasks } from "../../../i18n/t";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { getNextSeqNo, sortSegments } from "../../../stores/renderTurns";
import type { StreamContext } from "../../../stores/streamHandlers/streamSegments";
import { TASK_GRAPH_OPERATION } from "../constants";
import {
  applyTaskGraphOperation,
  taskGraphSnapshot,
  type TaskGraphOperationEvent,
} from "../builder/graphOpApplier";
import { builderRunDetail, runSavedTaskTest, summarizeBuilderRun } from "../builder/testRunBridge";
import { useTaskStore } from "../taskStore";
import type { TaskRunRecord } from "../types";
import {
  blankTaskDraft,
  draftDisplayName,
  latestTaskDraft,
  latestTaskDraftSegment,
  loadTaskDraftFromCenter,
  readTaskDraft,
  saveChatTaskDraft,
  TASK_DRAFT_SEG_TYPE,
  threadTaskDrafts,
  type ChatTaskDraft,
} from "./chatTaskDraft";

/** `${threadId}:${taskId}` → 该任务最近一次试运行。 */
const lastRunByTask = new Map<string, TaskRunRecord>();

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const eventRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};

const threadSegments = (ctx: StreamContext): ChatSegment[] =>
  ctx.get().segmentsByThread[ctx.threadId] || [];

function currentDraft(ctx: StreamContext): ChatTaskDraft {
  return latestTaskDraft(threadSegments(ctx)) ?? blankTaskDraft();
}

/**
 * 写入某任务的草稿并使其成为当前任务：当前轮已有该任务的卡片则原地更新（不是
 * 最新一张时顺移到末尾），否则在当前轮追加一张。
 */
function writeDraft(ctx: StreamContext, draft: ChatTaskDraft): void {
  ctx.set((s) => {
    const current = s.segmentsByThread[ctx.threadId] || [];
    const own = current.find(
      (segment) =>
        segment.turnId === ctx.assistantTurnId && readTaskDraft(segment)?.taskId === draft.taskId,
    );
    const next: ChatSegment[] = own
      ? sortSegments(
          current.map((segment) =>
            segment.id === own.id
              ? {
                  ...segment,
                  seqNo:
                    latestTaskDraftSegment(current)?.id === own.id
                      ? segment.seqNo
                      : getNextSeqNo(current),
                  metadata: { ...segment.metadata, taskDraft: draft },
                }
              : segment,
          ),
        )
      : sortSegments([
          ...current,
          {
            id: `seg-task-draft-${ctx.assistantTurnId}-${draft.taskId}`,
            threadId: ctx.threadId,
            turnId: ctx.assistantTurnId,
            seqNo: getNextSeqNo(current),
            createdAt: Date.now(),
            role: "assistant",
            segType: TASK_DRAFT_SEG_TYPE,
            content: "",
            metadata: { taskDraft: draft },
          },
        ]);
    return { segmentsByThread: { ...s.segmentsByThread, [ctx.threadId]: next } };
  });
  ctx.scheduleSave(ctx.threadId, threadSegments(ctx));
}

function taskResult(draft: ChatTaskDraft): Record<string, unknown> {
  return { task_id: draft.taskId, name: draftDisplayName(draft), graph: taskGraphSnapshot(draft) };
}

async function listTasks(ctx: StreamContext): Promise<Record<string, unknown>> {
  const store = useTaskStore.getState();
  if (!store.tasksLoaded) await store.loadTasks();
  const drafts = threadTaskDrafts(threadSegments(ctx));
  return {
    current_task_id: drafts[0]?.taskId ?? null,
    drafts: drafts.map((draft) => ({
      task_id: draft.taskId,
      name: draftDisplayName(draft),
      saved: draft.savedAt !== null,
      dirty: draft.dirty,
      node_count: draft.nodes.length,
    })),
    task_center: useTaskStore.getState().tasks.map((task) => ({
      task_id: task.id,
      name: task.name,
      enabled: task.enabled,
    })),
  };
}

async function openTask(ctx: StreamContext, taskId: string): Promise<Record<string, unknown>> {
  if (!taskId) throw new Error(tTasks("chatDraft.taskNotFound"));
  let draft = latestTaskDraft(threadSegments(ctx), taskId);
  if (!draft) {
    try {
      draft = await loadTaskDraftFromCenter(taskId);
    } catch {
      throw new Error(tTasks("chatDraft.taskNotFound"));
    }
  }
  writeDraft(ctx, draft);
  return taskResult(draft);
}

async function runDraftTest(ctx: StreamContext): Promise<Record<string, unknown>> {
  const saved = await saveChatTaskDraft(currentDraft(ctx));
  const taskId = saved.draft.taskId;
  writeDraft(ctx, saved.draft);
  const record = await runSavedTaskTest(saved.definition, {
    onNodeStatus: (nodeId, status, extra) => {
      const draft = latestTaskDraft(threadSegments(ctx), taskId);
      if (!draft) return;
      writeDraft(ctx, {
        ...draft,
        nodes: draft.nodes.map((node) =>
          node.id === nodeId
            ? {
                ...node,
                data: {
                  ...node.data,
                  ...extra,
                  runStatus: status as WorkflowNodeData["runStatus"],
                },
              }
            : node,
        ),
      });
    },
  });
  lastRunByTask.set(`${ctx.threadId}:${taskId}`, record);
  return summarizeBuilderRun(record);
}

async function runOperation(
  ctx: StreamContext,
  event: TaskGraphOperationEvent,
): Promise<Record<string, unknown>> {
  const args = event.arguments;
  switch (event.operation) {
    case TASK_GRAPH_OPERATION.TASK_LIST:
      return listTasks(ctx);
    case TASK_GRAPH_OPERATION.TASK_NEW: {
      const draft = blankTaskDraft(typeof args.name === "string" ? args.name.trim() : "");
      writeDraft(ctx, draft);
      return taskResult(draft);
    }
    case TASK_GRAPH_OPERATION.TASK_OPEN:
      return openTask(ctx, typeof args.task_id === "string" ? args.task_id : "");
    case TASK_GRAPH_OPERATION.RUN_TASK:
      return runDraftTest(ctx);
    case TASK_GRAPH_OPERATION.RUN_RESULT: {
      const lastRun = lastRunByTask.get(`${ctx.threadId}:${currentDraft(ctx).taskId}`);
      if (!lastRun) throw new Error(tTasks("chatDraft.noRunResult"));
      return builderRunDetail(lastRun, typeof args.node_id === "string" ? args.node_id : undefined);
    }
    default:
      break;
  }
  const draft = currentDraft(ctx);
  const applied = applyTaskGraphOperation(draft, event);
  const changed =
    applied.nodes !== draft.nodes || applied.edges !== draft.edges || applied.meta !== draft.meta;
  if (changed) {
    writeDraft(ctx, {
      ...draft,
      nodes: applied.nodes,
      edges: applied.edges,
      meta: applied.meta,
      dirty: draft.savedAt !== null,
    });
  }
  return applied.result;
}

async function applyChatTaskGraphOp(evt: Record<string, unknown>, ctx: StreamContext) {
  const operationId = typeof evt.operation_id === "string" ? evt.operation_id : "";
  const operation = typeof evt.operation === "string" ? evt.operation : "";
  if (!operationId) return;
  try {
    if (!operation) throw new Error(tTasks("builder.errorFailed"));
    const result = await runOperation(ctx, {
      operationId,
      operation,
      arguments: eventRecord(evt.arguments),
    });
    await invokeCmd(CMD.AGENT_SUBMIT_TASK_GRAPH_OPERATION_RESULT, {
      operationId,
      success: true,
      resultJson: JSON.stringify(result),
    });
  } catch (error) {
    await invokeCmd(CMD.AGENT_SUBMIT_TASK_GRAPH_OPERATION_RESULT, {
      operationId,
      success: false,
      error: errorText(error),
    });
  }
}

export function handleChatTaskGraphOp(evt: Record<string, unknown>, ctx: StreamContext): void {
  // 回传失败 = sidecar 已放弃该操作（超时 / 流结束），它自己会收尾本轮。
  void applyChatTaskGraphOp(evt, ctx).catch((error) =>
    logger.warn(`[task-chat] 改图结果回传失败 thread=${ctx.threadId}`, error),
  );
}
