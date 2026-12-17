/**
 * `agent.lite.threads.list` / `models.list` / `projects.list`（契约 §3.3、§3.4、§8）。
 *
 * 只做白名单投影：对话只列本插件建的、仍在列表里的；模型只列用户有权用的；项目只给 id 和名称。
 */
import { visibleWorkspaces } from "../../../entities/workspace/visibleWorkspaces";
import { awaitModelCatalog, isCatalogSettled } from "../../../stores/chatActions/sendModelGate";
import { useChatStore } from "../../../stores/chatStore";
import { useModelStore } from "../../../stores/modelStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import {
  ownedThreadIds,
  PLUGIN_AGENT_LITE_ERROR_KIND,
  PLUGIN_AGENT_LITE_REJECT_REASON,
  PluginAgentLiteError,
} from "../../plugin-agent-lite";

export interface AgentLiteThreadSummary {
  thread_id: string;
  title: string;
  /** 全局对话为 null（契约 §8）。 */
  project_id: string | null;
  updated_at: number;
  running: boolean;
}

export interface AgentLiteModelSummary {
  model_key: string;
  name: string;
  /** 新对话默认用的模型。 */
  is_default: boolean;
}

export interface AgentLiteProjectSummary {
  project_id: string;
  name: string;
}

/** 本插件建的对话，最近更新的排前面；已被用户删掉的不列。 */
export function listAgentLiteThreads(pluginId: string): { threads: AgentLiteThreadSummary[] } {
  const owned = new Set(ownedThreadIds(pluginId));
  const chat = useChatStore.getState();
  const threads = chat.threads
    .filter((thread) => owned.has(thread.id))
    .map((thread) => ({
      thread_id: thread.id,
      title: thread.title,
      project_id: thread.workspaceUuid ?? null,
      updated_at: thread.updatedAt,
      running: Boolean(chat.streamingByThread[thread.id]),
    }))
    .sort((left, right) => right.updated_at - left.updated_at);
  return { threads };
}

/**
 * 用户有权用的模型。模型目录还没有定论时等它刷新一次；仍没有定论就报暂不可用
 * （和 `agent.lite.send` 判模型时同一处理），不把「还没取到」说成「一个模型都没有」。
 */
export async function listAgentLiteModels(): Promise<{ models: AgentLiteModelSummary[] }> {
  if (!isCatalogSettled(useModelStore.getState().catalogStatus)) await awaitModelCatalog();
  const state = useModelStore.getState();
  if (!isCatalogSettled(state.catalogStatus)) {
    throw new PluginAgentLiteError(PLUGIN_AGENT_LITE_ERROR_KIND.UNAVAILABLE, {
      reason: PLUGIN_AGENT_LITE_REJECT_REASON.MODEL_CATALOG_UNAVAILABLE,
    });
  }
  const models = state.models.map((model) => ({
    model_key: model.key,
    name: model.displayName || model.label,
    is_default: model.key === state.selectedModelKey,
  }));
  return { models };
}

/** 已登记且未归档的项目；工作区状态还没加载时先加载一次。全局不单列。 */
export async function listAgentLiteProjects(): Promise<{ projects: AgentLiteProjectSummary[] }> {
  if (!useWorkspaceStore.getState().state) await useWorkspaceStore.getState().load();
  const workspaces = visibleWorkspaces(useWorkspaceStore.getState().state?.workspaces ?? []);
  return {
    projects: workspaces.map((workspace) => ({
      project_id: workspace.uuid,
      name: workspace.name,
    })),
  };
}
