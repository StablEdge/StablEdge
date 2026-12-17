/**
 * 对话页任务档的任务草稿（设计：docs/mode/会话模式与自动化任务边界.md §5.3）。
 *
 * 草稿没有独立存储：它就是会话里 `task_draft` segment 的 `metadata.taskDraft`，
 * 随会话落库、随历史回放。一个会话可以有多个任务，按 `taskId` 区分；每个改动过
 * 某任务的助手轮次各留一张该任务的卡片快照，每个任务只有最新一张可保存 / 打开。
 * 「当前任务」= 序号最大的那张卡片对应的任务，graph_* 操作都作用于它。
 */
import type { ChatSegment } from "../../../entities/chat/types";
import { tTasks } from "../../../i18n/t";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import type { TaskGraphCanvasState } from "../builder/graphOpApplier";
import { taskGraphSnapshot } from "../builder/graphOpApplier";
import { nodeSchemas } from "../builder/taskBuilderRequest";
import { loadTaskBuilderResources } from "../builder/taskBuilderResources";
import { taskGraphToFlow } from "../graphAdapter";
import {
  BLANK_TASK_GRAPH,
  loadTaskDefinitionFlow,
  persistTaskDefinition,
} from "../taskDefinitionPersist";
import { useTaskStore } from "../taskStore";
import type { TaskDefinition } from "../types";
import { makeTaskId } from "../utils";

export const TASK_DRAFT_SEG_TYPE = "task_draft" as const;

export interface ChatTaskDraft extends TaskGraphCanvasState {
  taskId: string;
  createdAt: string;
  /** 从任务中心载入的任务保留原工作区；对话里新建的为 `null`。 */
  workspace?: string | null;
  /** 最近一次保存到任务中心的时间；`null` = 从未保存。 */
  savedAt: string | null;
  /** 保存后又被改动过。 */
  dirty: boolean;
}

export function blankTaskDraft(name = ""): ChatTaskDraft {
  const { nodes, edges } = taskGraphToFlow(BLANK_TASK_GRAPH);
  return {
    taskId: makeTaskId(),
    createdAt: new Date().toISOString(),
    workspace: null,
    savedAt: null,
    dirty: false,
    nodes,
    edges,
    meta: { name, description: "", scheduleKind: "none", scheduleExpr: "", enabled: true },
  };
}

/** 把任务中心已保存的任务载入为草稿（视为已保存、无改动）。 */
export async function loadTaskDraftFromCenter(taskId: string): Promise<ChatTaskDraft> {
  const loaded = await loadTaskDefinitionFlow(taskId);
  return {
    taskId,
    createdAt: loaded.createdAt,
    workspace: loaded.workspace,
    savedAt: loaded.definition.updatedAt,
    dirty: false,
    nodes: loaded.nodes,
    edges: loaded.edges,
    meta: loaded.meta,
  };
}

export function readTaskDraft(segment: ChatSegment): ChatTaskDraft | null {
  if (segment.segType !== TASK_DRAFT_SEG_TYPE) return null;
  const draft = segment.metadata?.taskDraft as ChatTaskDraft | undefined;
  return draft && typeof draft.taskId === "string" && Array.isArray(draft.nodes) ? draft : null;
}

/** 某任务（缺省 = 当前任务）最新的草稿卡片。 */
export function latestTaskDraftSegment(
  segments: ChatSegment[],
  taskId?: string,
): ChatSegment | null {
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const draft = readTaskDraft(segments[i]);
    if (draft && (taskId === undefined || draft.taskId === taskId)) return segments[i];
  }
  return null;
}

export function latestTaskDraft(segments: ChatSegment[], taskId?: string): ChatTaskDraft | null {
  const segment = latestTaskDraftSegment(segments, taskId);
  return segment ? readTaskDraft(segment) : null;
}

/** 本会话每个任务的最新草稿，按最近操作倒序（首项即当前任务）。 */
export function threadTaskDrafts(segments: ChatSegment[]): ChatTaskDraft[] {
  const seen = new Set<string>();
  const drafts: ChatTaskDraft[] = [];
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const draft = readTaskDraft(segments[i]);
    if (!draft || seen.has(draft.taskId)) continue;
    seen.add(draft.taskId);
    drafts.push(draft);
  }
  return drafts;
}

export function draftDisplayName(draft: ChatTaskDraft): string {
  return draft.meta.name.trim() || tTasks("chatDraft.untitled");
}

/** 任务档请求在普通对话请求之上追加的 task_builder 字段。 */
export async function taskBuilderRequestFields(segments: ChatSegment[], modelKey: string) {
  const drafts = threadTaskDrafts(segments);
  const current = drafts[0];
  const resources = await loadTaskBuilderResources(modelKey);
  return {
    task_builder: true,
    task_builder_context: {
      task_id: current?.taskId,
      node_schemas: nodeSchemas(),
      graph: taskGraphSnapshot(current ?? blankTaskDraft()),
      multi_task: true,
      drafts: drafts.map((draft) => ({
        task_id: draft.taskId,
        name: draftDisplayName(draft),
        saved: draft.savedAt !== null,
      })),
      resources,
    },
  };
}

/** 任务中心里的版本比草稿上次保存的更新：拒绝覆盖，以任务中心为准。 */
export class TaskDraftConflictError extends Error {
  constructor() {
    super(tTasks("chatDraft.conflict"));
    this.name = "TaskDraftConflictError";
  }
}

async function assertNotEditedElsewhere(draft: ChatTaskDraft): Promise<void> {
  if (!draft.savedAt) return;
  let stored: TaskDefinition;
  try {
    stored = await invokeCmd(CMD.TASK_GET, { taskId: draft.taskId });
  } catch {
    return; // 已在任务中心删除：按新任务重新保存。
  }
  if (Date.parse(stored.updatedAt) > Date.parse(draft.savedAt)) {
    throw new TaskDraftConflictError();
  }
}

/** 草稿落盘为任务中心的任务；未命名时用默认名，避免卡在元信息校验上。 */
export async function saveChatTaskDraft(
  draft: ChatTaskDraft,
): Promise<{ draft: ChatTaskDraft; definition: TaskDefinition }> {
  await assertNotEditedElsewhere(draft);
  const meta = draft.meta.name.trim()
    ? draft.meta
    : { ...draft.meta, name: draftDisplayName(draft) };
  const { definition, nodes } = await persistTaskDefinition(
    {
      taskId: draft.taskId,
      createdAt: draft.createdAt,
      workspace: draft.workspace ?? null,
      meta,
    },
    draft.nodes,
    draft.edges,
  );
  await useTaskStore.getState().loadTasks();
  return {
    definition,
    draft: { ...draft, meta, nodes, savedAt: definition.updatedAt, dirty: false },
  };
}
