/**
 * 插件 bridge 上 `agent.lite.*` 与 `agent.trigger` 的统一入口（契约 §1–§3、§10）。
 *
 * 侧栏面板、整页的处理器直接调 {@link handleAgentBridgeMethod}；独立窗口的请求由宿主中继到
 * 主窗口后也调它（`surface.capabilities` 用宿主随请求带来的授权清单，第 10 节第 24 条）。
 * 编辑器、标题栏、信息条、开发预览不接这个入口，它们各自的处理器照旧拒绝这些方法。
 *
 * 这里判权限、换参数形状、把引擎错误换成 bridge 错误；发送、排队、停止都在引擎
 * （`features/plugin-agent-lite`）里。
 */
import type { ImageAttachment } from "../../../entities/chat/historyTypes";
import type { PluginBindingPayload } from "../../../entities/chat/sendTypes";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD as METHOD,
} from "../../../generated/pluginWorkspaceProtocol";
import { logger } from "../../../platform/log";
import { auditPluginWorkspaceAgentTrigger } from "../../../platform/pluginWorkspace";
import {
  PLUGIN_AGENT_LITE_FIELD,
  PLUGIN_AGENT_LITE_THREAD_KIND as THREAD_KIND,
  sendPluginAgentLite,
  stopPluginAgentLiteRun,
  type PluginAgentLiteOrigin,
  type PluginAgentLiteSendResult,
} from "../../plugin-agent-lite";
import { bridgeError } from "../bridgeMessaging";
import { AGENT_BRIDGE_LOG_TAG, AGENT_CAPABILITY, AGENT_LITE_METHODS } from "./constants";
import {
  agentCapabilityDenied,
  agentCaptureUnavailable,
  invalidAgentParam,
  toAgentBridgeError,
} from "./errors";
import {
  agentCaptureParams,
  agentHistoryBeforeParam,
  agentHistoryLimitParam,
  agentSendParams,
  agentThreadIdParam,
  agentTriggerMessage,
  type AgentCaptureParams,
  type AgentSendParams,
} from "./params";
import { listAgentLiteModels, listAgentLiteProjects, listAgentLiteThreads } from "./queries";
import { revealAgentLiteThread, showChatPage } from "./reveal";
import { getAgentLiteThreadMessages } from "./threadMessages";

type Params = Record<string, unknown>;

/** 一次发送里由界面决定的部分；每次发送现取一份，锚点和回调用的是同一时刻的状态。 */
export interface AgentSendContext {
  /**
   * `thread.kind="current"` 的锚点：侧栏面板传面板锚定的对话，锚在草稿上传 null（新建）；
   * 整页、窗口省略（主窗口当前活动对话）。
   */
  anchorThreadId?: string | null;
  /** 随消息带的工作区绑定：只有发布过快照的侧栏面板带（第 10 节第 12 条）。 */
  pluginBindings?: PluginBindingPayload[];
  /**
   * 目标对话落实后同步调用。`created`：这一轮新建了对话；`current`：这一轮发的是「当前对话」
   * （面板锚在草稿上时据此迁草稿，第 10 节第 17、25 条）。
   */
  onThreadReady?: (threadId: string, created: boolean, current: boolean) => void;
}

/** 发起请求的界面实例。 */
export interface AgentBridgeSurface {
  origin: PluginAgentLiteOrigin;
  /** 这个界面实例持有的权限。 */
  capabilities: readonly string[];
  sendContext?: () => AgentSendContext;
  /** 把插件截的图转存成这一轮的附件；不支持截图的界面（整页、窗口、预览）不给。 */
  saveCapture?: (capture: AgentCaptureParams, threadId: string) => Promise<ImageAttachment>;
}

export interface AgentTriggerOptions {
  /** 加在正文前的抬头（开发预览用，第 10 节第 1 条）；正式路径不加任何前缀。 */
  header?: string;
  /** true：受理后不把应用切到对话页（开发预览保留现状）。 */
  stayOnPage?: boolean;
}

export interface AgentTriggerResult {
  trigger_id: string;
  thread_id: string;
  sent: true;
}

function requireCapability(surface: AgentBridgeSurface, capability: string): void {
  if (!surface.capabilities.includes(capability)) throw agentCapabilityDenied(capability);
}

/** 请求带了截图时核对界面和权限；没带返回 null。 */
function requestedCapture(params: Params, surface: AgentBridgeSurface): AgentCaptureParams | null {
  const capture = agentCaptureParams(params);
  if (!capture) return null;
  if (!surface.saveCapture) throw agentCaptureUnavailable();
  requireCapability(surface, AGENT_CAPABILITY.CAPTURE);
  return capture;
}

/** 目标对话定下来之后把截图转存成附件（转存要用对话 id）。 */
function captureResolver(
  surface: AgentBridgeSurface,
  requested: AgentCaptureParams | null,
): ((threadId: string) => Promise<ImageAttachment[]>) | undefined {
  const capture = requested;
  const { saveCapture } = surface;
  if (!capture || !saveCapture) return undefined;
  return async (threadId) => [await saveCapture(capture, threadId)];
}

async function startRun(
  surface: AgentBridgeSurface,
  parsed: AgentSendParams,
  capture: AgentCaptureParams | null,
): Promise<PluginAgentLiteSendResult> {
  const context = surface.sendContext?.() ?? {};
  const { onThreadReady, pluginBindings } = context;
  const resolveAttachments = captureResolver(surface, capture);
  const current = (parsed.thread?.kind ?? THREAD_KIND.CURRENT) === THREAD_KIND.CURRENT;
  return sendPluginAgentLite({
    origin: surface.origin,
    ...parsed,
    ...(context.anchorThreadId === undefined ? {} : { anchorThreadId: context.anchorThreadId }),
    ...(pluginBindings?.length ? { pluginBindings } : {}),
    ...(resolveAttachments ? { resolveAttachments } : {}),
    ...(onThreadReady
      ? {
          onThreadReady: (threadId: string, created: boolean) =>
            onThreadReady(threadId, created, current),
        }
      : {}),
  });
}

async function triggerRun(
  params: Params,
  surface: AgentBridgeSurface,
  options: AgentTriggerOptions,
): Promise<AgentTriggerResult> {
  requireCapability(surface, AGENT_CAPABILITY.TRIGGER);
  const body = agentTriggerMessage(params).trim();
  // 抬头会让空正文变成非空，所以正文为空在这里先拒。
  if (!body) throw invalidAgentParam(PLUGIN_AGENT_LITE_FIELD.MESSAGE);
  const capture = requestedCapture(params, surface);
  const message = options.header ? `${options.header}\n${body}` : body;
  const run = await startRun(surface, { message, thread: { kind: THREAD_KIND.CURRENT } }, capture);
  const { instanceId } = surface.origin;
  void auditPluginWorkspaceAgentTrigger(
    instanceId,
    run.runId,
    run.threadId,
    capture !== null,
  ).catch((error: unknown) => {
    logger.warn(`${AGENT_BRIDGE_LOG_TAG} agent.trigger 审计失败 run=${run.runId}:`, error);
  });
  if (!options.stayOnPage) showChatPage();
  return { trigger_id: run.runId, thread_id: run.threadId, sent: true };
}

/**
 * `agent.trigger`（契约 §3.6）：等价于往「当前对话」发一轮，不限频、对话正忙就排队、不要求聚焦
 * 和已发布快照、正文不限 4096 字。返回形状不变，`trigger_id` 是这一轮的 `run_id`，`sent: true`
 * 表示已受理或已排队；被拒抛 bridge 错误。旧的审计调用改在受理或排队之后记，失败只写日志
 * （第 10 节第 19 条）。
 */
export async function runAgentTrigger(
  params: Params,
  surface: AgentBridgeSurface,
  options: AgentTriggerOptions = {},
): Promise<AgentTriggerResult> {
  try {
    return await triggerRun(params, surface, options);
  } catch (error: unknown) {
    throw toAgentBridgeError(error);
  }
}

async function runLiteMethod(
  method: string,
  params: Params,
  surface: AgentBridgeSurface,
): Promise<unknown> {
  requireCapability(surface, AGENT_CAPABILITY.LITE);
  const { pluginId } = surface.origin;
  switch (method) {
    case METHOD.AGENT_LITE_SEND: {
      const parsed = agentSendParams(params);
      const run = await startRun(surface, parsed, requestedCapture(params, surface));
      return { run_id: run.runId, thread_id: run.threadId, queued: run.queued };
    }
    case METHOD.AGENT_LITE_STOP:
      return stopPluginAgentLiteRun({ pluginId }, agentThreadIdParam(params));
    case METHOD.AGENT_LITE_THREADS_LIST:
      return listAgentLiteThreads(pluginId);
    case METHOD.AGENT_LITE_THREADS_GET:
      return getAgentLiteThreadMessages(
        pluginId,
        agentThreadIdParam(params),
        agentHistoryLimitParam(params),
        agentHistoryBeforeParam(params),
      );
    case METHOD.AGENT_LITE_MODELS_LIST:
      return listAgentLiteModels();
    case METHOD.AGENT_LITE_PROJECTS_LIST:
      return listAgentLiteProjects();
    case METHOD.AGENT_LITE_REVEAL:
      return revealAgentLiteThread(agentThreadIdParam(params), params.user_activated === true);
    default:
      throw bridgeError(
        PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
        "Unsupported bridge method",
      );
  }
}

/** `agent.lite.*` 方法。 */
export function isAgentLiteMethod(method: string): boolean {
  return AGENT_LITE_METHODS.has(method);
}

/** 这个方法归本入口管（`agent.lite.*` 或 `agent.trigger`）。 */
export function isAgentBridgeMethod(method: string): boolean {
  return isAgentLiteMethod(method) || method === METHOD.AGENT_TRIGGER;
}

/**
 * 处理一次 Agent 方法调用。不归本入口管的方法返回 `{ handled: false }`；归它管的要么返回结果，
 * 要么抛带 `code`（和可选 `details`）的 bridge 错误。
 */
export async function handleAgentBridgeMethod(
  method: string,
  params: Params,
  surface: AgentBridgeSurface,
): Promise<{ handled: boolean; result?: unknown }> {
  if (!isAgentBridgeMethod(method)) return { handled: false };
  try {
    const result =
      method === METHOD.AGENT_TRIGGER
        ? await runAgentTrigger(params, surface)
        : await runLiteMethod(method, params, surface);
    return { handled: true, result };
  } catch (error: unknown) {
    throw toAgentBridgeError(error);
  }
}
