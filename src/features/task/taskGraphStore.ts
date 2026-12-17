/**
 * 任务节点图编辑器的 zustand store（画布编排层，设计 §6.3）。
 *
 * 任务的创建与编辑一律走画布（结构对齐视频创作）：新建即打开带
 * start / end 锚点的空图，任务级元信息（名称 / 描述 / 调度）在画布
 * 右侧「任务设置」面板编辑（`meta`）。与 `taskStore.ts`（列表 / 运行）
 * 分治；图形状换形走 `graphAdapter.ts` 纯函数；脚本源码独立落
 * `scripts/`（`sourceDraft` 只在画布会话内暂存，保存时经
 * `task_script_save` 换取规范文件名，设计 §5.1）。
 */
import type { Edge, Node } from "@xyflow/react";
import { create } from "zustand";
import type { WorkflowEdgeData, WorkflowNodeData } from "../../types/workflow";
import { tTasks } from "../../i18n/t";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { taskGraphToFlow, taskGraphTopoTypes } from "./graphAdapter";
import {
  BLANK_TASK_GRAPH,
  loadTaskDefinitionFlow,
  persistTaskDefinition,
  validateTaskMeta,
} from "./taskDefinitionPersist";
import { useTaskStore } from "./taskStore";
import { makeTaskId } from "./utils";
import type { TaskDefinition, TaskMetaForm } from "./types";

export { validateTaskMeta };

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export interface TaskGraphEditorSession {
  taskId: string;
  /** 新建（尚未落盘）；保存失败可重试，取消即丢弃。 */
  isNew: boolean;
  createdAt: string;
  workspace: string | null;
  meta: TaskMetaForm;
  nodes: Node<WorkflowNodeData>[];
  edges: Edge<WorkflowEdgeData>[];
}

interface TaskGraphStoreState {
  /** `null` = 画布关闭。 */
  editor: TaskGraphEditorSession | null;
  saving: boolean;
  /** taskId → 拓扑序节点类型链（可选预览缓存）。 */
  previews: Record<string, string[]>;
  lastError: string | null;

  /** 新建任务：带已确认名称打开 start / end 空画布（不落盘）。 */
  openCreate: (name: string) => void;
  openEditor: (taskId: string) => Promise<void>;
  /** 打开一份未落盘的画布会话（对话里没通过保存校验的草稿），在画布里补完再保存。 */
  openSession: (session: TaskGraphEditorSession) => void;
  closeEditor: () => void;
  updateMeta: (patch: Partial<TaskMetaForm>) => void;
  /** 画布本地编辑结果落盘（元信息校验 → 脚本源码 → 图 → definition）。 */
  saveEditor: (nodes: Node<WorkflowNodeData>[], edges: Edge<WorkflowEdgeData>[]) => Promise<void>;
  /** Builder 测试运行保存：保持画布打开并返回刚落盘的 definition。 */
  saveEditorForTest: (
    nodes: Node<WorkflowNodeData>[],
    edges: Edge<WorkflowEdgeData>[],
  ) => Promise<TaskDefinition>;
  loadPreviews: (taskIds: string[]) => Promise<void>;
  clearError: () => void;
}

export const useTaskGraphStore = create<TaskGraphStoreState>()((set, get) => ({
  editor: null,
  saving: false,
  previews: {},
  lastError: null,

  openCreate: (name) => {
    const { nodes, edges } = taskGraphToFlow(BLANK_TASK_GRAPH);
    set({
      editor: {
        taskId: makeTaskId(),
        isNew: true,
        createdAt: new Date().toISOString(),
        workspace: null,
        meta: {
          name: name.trim(),
          description: "",
          scheduleKind: "none",
          scheduleExpr: "",
          enabled: true,
        },
        nodes,
        edges,
      },
    });
  },

  openEditor: async (taskId) => {
    try {
      const loaded = await loadTaskDefinitionFlow(taskId);
      set({
        editor: {
          taskId,
          isNew: false,
          createdAt: loaded.createdAt,
          workspace: loaded.workspace,
          meta: loaded.meta,
          nodes: loaded.nodes,
          edges: loaded.edges,
        },
      });
    } catch (e) {
      set({ lastError: errMsg(e) });
    }
  },

  openSession: (session) => set({ editor: session, lastError: null }),

  closeEditor: () => set({ editor: null }),

  updateMeta: (patch) => {
    const { editor } = get();
    if (editor) set({ editor: { ...editor, meta: { ...editor.meta, ...patch } } });
  },

  saveEditor: async (nodes, edges) => {
    const { editor } = get();
    if (!editor) return;
    const invalidKey = validateTaskMeta(editor.meta);
    if (invalidKey) {
      set({ lastError: tTasks(invalidKey) });
      return;
    }
    set({ saving: true });
    try {
      const { definition, nodes: resolved } = await persistTaskDefinition(editor, nodes, edges);
      set({
        // 保存只持久化当前画布，不应把用户强制退回任务列表。
        editor: {
          ...editor,
          isNew: false,
          nodes: resolved,
          edges,
        },
        previews: {
          ...get().previews,
          [editor.taskId]: taskGraphTopoTypes(definition.graph),
        },
      });
      await useTaskStore.getState().loadTasks();
    } catch (e) {
      set({ lastError: errMsg(e) });
    } finally {
      set({ saving: false });
    }
  },

  saveEditorForTest: async (nodes, edges) => {
    const { editor } = get();
    if (!editor) throw new Error(tTasks("error.editorClosed"));
    const invalidKey = validateTaskMeta(editor.meta);
    if (invalidKey) throw new Error(tTasks(invalidKey));
    set({ saving: true, lastError: null });
    try {
      const { definition, nodes: resolved } = await persistTaskDefinition(editor, nodes, edges);
      set({
        editor: { ...editor, isNew: false, nodes: resolved, edges },
        previews: {
          ...get().previews,
          [editor.taskId]: taskGraphTopoTypes(definition.graph),
        },
      });
      await useTaskStore.getState().loadTasks();
      return definition;
    } catch (e) {
      set({ lastError: errMsg(e) });
      throw e;
    } finally {
      set({ saving: false });
    }
  },

  loadPreviews: async (taskIds) => {
    const entries = await Promise.all(
      taskIds.map(async (id) => {
        try {
          const def = await invokeCmd(CMD.TASK_GET, { taskId: id });
          return [id, taskGraphTopoTypes(def.graph)] as const;
        } catch {
          return [id, undefined] as const;
        }
      }),
    );
    const previews: Record<string, string[]> = {};
    for (const [id, types] of entries) {
      if (types) previews[id] = types;
    }
    set({ previews });
  },

  clearError: () => set({ lastError: null }),
}));
