/**
 * 定目标对话与这一轮的模型（契约 §3.1 `thread` / `model_key`）。
 *
 * 顺序有讲究：先 {@link planThread}（只查、不建），再 {@link resolveTurnModel}（模型不合规就在
 * 这里拒掉），最后才 {@link materializeThread} 真正建对话——被拒的请求不会留下一条空对话。
 *
 * - `current`：`anchorThreadId` 由 bridge 线按界面给出（面板锚点；整页 / 窗口省略 = 主窗口活动
 *   对话；null = 锚在草稿上）。对话不存在、是子代理执行线或锚在草稿上时按 `new` 处理，
 *   落在输入框草稿选定的项目里。
 * - `id`：本窗口列表里没有就重拉一次列表再找（可能刚由别处创建），仍没有报 THREAD_NOT_FOUND。
 * - `new`：`project_id` 必须是已登记的项目；省略落在全局。新对话只开标签、不切走当前对话，
 *   并记为「本插件建的对话」。
 */
import {
  PLUGIN_AGENT_LITE_ERROR_KIND,
  PLUGIN_AGENT_LITE_REJECT_REASON,
  PLUGIN_AGENT_LITE_THREAD_KIND,
} from "./constants";
import { PluginAgentLiteError } from "./errors";
import { liteHost } from "./liteHost";
import { useOwnedThreadsStore } from "./ownedThreadsStore";
import type { PluginAgentLiteSendRequest } from "./types";

const PLAN_EXISTING = "existing";
const PLAN_CREATE = "create";

export type ThreadPlan =
  | { kind: typeof PLAN_EXISTING; threadId: string }
  | { kind: typeof PLAN_CREATE; projectId: string | null; title?: string };

function threadListed(threadId: string): boolean {
  return liteHost.chat().threads.some((thread) => thread.id === threadId);
}

function currentPlan(anchor: string | null | undefined): ThreadPlan {
  const chat = liteHost.chat();
  const candidate = anchor === undefined ? chat.activeThreadId : anchor;
  if (candidate && !liteHost.isSubagentThread(candidate) && threadListed(candidate)) {
    return { kind: PLAN_EXISTING, threadId: candidate };
  }
  return { kind: PLAN_CREATE, projectId: chat.draftWorkspaceUuid ?? null };
}

/** 定目标对话（不建）。 */
export async function planThread(request: PluginAgentLiteSendRequest): Promise<ThreadPlan> {
  const target = request.thread ?? { kind: PLUGIN_AGENT_LITE_THREAD_KIND.CURRENT };
  if (target.kind === PLUGIN_AGENT_LITE_THREAD_KIND.CURRENT) {
    return currentPlan(request.anchorThreadId);
  }
  if (target.kind === PLUGIN_AGENT_LITE_THREAD_KIND.ID) {
    if (!liteHost.isSubagentThread(target.threadId)) {
      if (threadListed(target.threadId)) return { kind: PLAN_EXISTING, threadId: target.threadId };
      await liteHost.chat().refreshThreadList();
      if (threadListed(target.threadId)) return { kind: PLAN_EXISTING, threadId: target.threadId };
    }
    throw new PluginAgentLiteError(PLUGIN_AGENT_LITE_ERROR_KIND.THREAD_NOT_FOUND);
  }
  const projectId = target.projectId ?? null;
  if (projectId !== null && !(await liteHost.projectExists(projectId))) {
    throw new PluginAgentLiteError(PLUGIN_AGENT_LITE_ERROR_KIND.PROJECT_NOT_FOUND);
  }
  const title = target.title?.trim();
  return { kind: PLAN_CREATE, projectId, ...(title ? { title } : {}) };
}

async function ensureModelCatalog(): Promise<void> {
  if (liteHost.modelCatalogSettled()) return;
  await liteHost.awaitModelCatalog();
  if (liteHost.modelCatalogSettled()) return;
  throw new PluginAgentLiteError(PLUGIN_AGENT_LITE_ERROR_KIND.UNAVAILABLE, {
    reason: PLUGIN_AGENT_LITE_REJECT_REASON.MODEL_CATALOG_UNAVAILABLE,
  });
}

/**
 * 这一轮的模型：插件指定的优先（只管这一轮），否则用目标对话自己的（新对话用默认）。
 * 插件指定了无权用的模型报 MODEL_NOT_ALLOWED；没指定、对话自己的模型已不可用报 REJECTED。
 */
export async function resolveTurnModel(plan: ThreadPlan, requested?: string): Promise<string> {
  await ensureModelCatalog();
  const explicit = requested?.trim();
  const threadId = plan.kind === PLAN_EXISTING ? plan.threadId : null;
  const modelKey = explicit || liteHost.threadModelKey(threadId);
  if (modelKey && liteHost.isModelAuthorized(modelKey)) return modelKey;
  if (explicit) throw new PluginAgentLiteError(PLUGIN_AGENT_LITE_ERROR_KIND.MODEL_NOT_ALLOWED);
  throw new PluginAgentLiteError(PLUGIN_AGENT_LITE_ERROR_KIND.REJECTED, {
    reason: PLUGIN_AGENT_LITE_REJECT_REASON.MODEL_NOT_AUTHORIZED,
  });
}

/** 这个计划会不会新建对话。 */
export function planCreatesThread(plan: ThreadPlan): boolean {
  return plan.kind === PLAN_CREATE;
}

/** 落实目标对话：已有的原样返回；要新建的只开标签（不切走）并登记为本插件建的对话。 */
export function materializeThread(plan: ThreadPlan, pluginId: string): string {
  if (plan.kind === PLAN_EXISTING) return plan.threadId;
  const threadId = liteHost.chat().createThread(plan.projectId, undefined, {
    activate: false,
    ...(plan.title ? { title: plan.title } : {}),
  });
  useOwnedThreadsStore.getState().register(threadId, pluginId, liteHost.now());
  return threadId;
}
