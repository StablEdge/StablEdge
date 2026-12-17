/**
 * 插件传来的参数（snake_case）→ 引擎请求（camelCase）。
 *
 * 只换字段名、核对顶层类型；条数、长度、取值范围由引擎的 `validateSendRequest` 统一校验并在
 * `details.field` 里报契约字段路径。SDK 对没给的字段传 `undefined`，这里把 `null` 也当作没给。
 */
import {
  PLUGIN_AGENT_LITE_FIELD as FIELD,
  PLUGIN_AGENT_LITE_THREAD_KIND as THREAD_KIND,
  type PluginAgentLiteSendRequest,
  type PluginAgentLiteSummon,
  type PluginAgentLiteThreadTarget,
} from "../../plugin-agent-lite";
import { AGENT_LITE_PARAM_FIELD, AGENT_LITE_THREADS_GET_LIMIT } from "./constants";
import { invalidAgentParam } from "./errors";

type Params = Record<string, unknown>;

/** 引擎请求里由插件参数决定的四项。 */
export type AgentSendParams = Pick<
  PluginAgentLiteSendRequest,
  "message" | "thread" | "modelKey" | "summon"
>;

/** 插件请求带的截图（`agent.trigger` 与 `agent.lite.send` 同形）。 */
export interface AgentCaptureParams {
  blobId: string;
  providerId: string;
}

function isRecord(value: unknown): value is Params {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== "string") throw invalidAgentParam(field);
  return value;
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return requiredText(value, field);
}

function threadParam(value: unknown): PluginAgentLiteThreadTarget | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) throw invalidAgentParam(FIELD.THREAD);
  switch (value.kind) {
    case THREAD_KIND.CURRENT:
      return { kind: THREAD_KIND.CURRENT };
    case THREAD_KIND.ID:
      return {
        kind: THREAD_KIND.ID,
        threadId: requiredText(value.thread_id, FIELD.THREAD_ID),
      };
    case THREAD_KIND.NEW: {
      const projectId = optionalText(value.project_id, FIELD.PROJECT_ID);
      const title = optionalText(value.title, FIELD.TITLE);
      return {
        kind: THREAD_KIND.NEW,
        ...(projectId === undefined ? {} : { projectId }),
        ...(title === undefined ? {} : { title }),
      };
    }
    default:
      throw invalidAgentParam(FIELD.THREAD);
  }
}

function summonParam(value: unknown): PluginAgentLiteSummon | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) throw invalidAgentParam(AGENT_LITE_PARAM_FIELD.SUMMON);
  // 两个数组的条数、每一项的形状和长度由引擎逐项校验，这里只取出这两项、不带插件多传的字段。
  const picked: { skills?: unknown; capabilities?: unknown } = {
    ...(value.skills === undefined || value.skills === null ? {} : { skills: value.skills }),
    ...(value.capabilities === undefined || value.capabilities === null
      ? {}
      : { capabilities: value.capabilities }),
  };
  return picked as PluginAgentLiteSummon;
}

/** `agent.lite.send` 的参数。 */
export function agentSendParams(params: Params): AgentSendParams {
  const thread = threadParam(params.thread);
  const modelKey = optionalText(params.model_key, FIELD.MODEL_KEY);
  const summon = summonParam(params.summon);
  return {
    message: requiredText(params.message, FIELD.MESSAGE),
    ...(thread === undefined ? {} : { thread }),
    ...(modelKey === undefined ? {} : { modelKey }),
    ...(summon === undefined ? {} : { summon }),
  };
}

/** `agent.trigger` 的正文（其余参数只有截图，见 {@link agentCaptureParams}）。 */
export function agentTriggerMessage(params: Params): string {
  return requiredText(params.message, FIELD.MESSAGE);
}

/** 请求带的截图：两个字段都是非空字符串才算带了（与旧 `agent.trigger` 的判法一致）。 */
export function agentCaptureParams(params: Params): AgentCaptureParams | null {
  const { capture_blob_id: blobId, capture_provider_id: providerId } = params;
  if (typeof blobId !== "string" || !blobId) return null;
  if (typeof providerId !== "string" || !providerId) return null;
  return { blobId, providerId };
}

/** `stop` / `threads.get` / `reveal` 的 `thread_id`：必填、非空。 */
export function agentThreadIdParam(params: Params): string {
  const threadId = params.thread_id;
  if (typeof threadId !== "string" || !threadId) {
    throw invalidAgentParam(AGENT_LITE_PARAM_FIELD.THREAD_ID);
  }
  return threadId;
}

/** `threads.get` 的 `limit`：省略取默认值；给了就必须是 1 到上限之间的整数。 */
export function agentHistoryLimitParam(params: Params): number {
  const { limit } = params;
  if (limit === undefined || limit === null) return AGENT_LITE_THREADS_GET_LIMIT.DEFAULT;
  if (
    typeof limit !== "number" ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > AGENT_LITE_THREADS_GET_LIMIT.MAX
  ) {
    throw invalidAgentParam(AGENT_LITE_PARAM_FIELD.LIMIT);
  }
  return limit;
}

/** `threads.get` 的 `before`：上一页最早一条消息的 id；省略表示取最新的一页。 */
export function agentHistoryBeforeParam(params: Params): string | undefined {
  const { before } = params;
  if (before === undefined || before === null) return undefined;
  if (typeof before !== "string" || !before) {
    throw invalidAgentParam(AGENT_LITE_PARAM_FIELD.BEFORE);
  }
  return before;
}
