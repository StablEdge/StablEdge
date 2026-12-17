/**
 * `agent.lite.send` 参数校验（契约 §3.1、§8）。参数来自插件，类型标注之外仍按运行时值逐项核：
 * 不合规抛 `INVALID_REQUEST`，`details.field` 写契约里的 snake_case 字段路径。
 *
 * 正文不设字数上限（受 bridge 单条 1 MiB 约束，超长正文由发送链路自动转存），只要求去掉首尾
 * 空白后至少 1 字。
 */
import {
  PLUGIN_AGENT_LITE_CAPABILITY_KINDS,
  PLUGIN_AGENT_LITE_LIMITS,
  PLUGIN_AGENT_LITE_THREAD_KIND,
} from "./constants";
import { invalidRequest } from "./errors";
import type { PluginAgentLiteSendRequest, PluginAgentLiteSummon } from "./types";

/** 报错时写进 `details.field` 的字段路径（与契约字段名一致）。 */
export const PLUGIN_AGENT_LITE_FIELD = {
  MESSAGE: "message",
  MODEL_KEY: "model_key",
  THREAD: "thread",
  THREAD_ID: "thread.thread_id",
  PROJECT_ID: "thread.project_id",
  TITLE: "thread.title",
  SKILLS: "summon.skills",
  CAPABILITIES: "summon.capabilities",
} as const;

const LIMITS = PLUGIN_AGENT_LITE_LIMITS;
const FIELD = PLUGIN_AGENT_LITE_FIELD;
const CAPABILITY_KINDS: ReadonlySet<string> = new Set(PLUGIN_AGENT_LITE_CAPABILITY_KINDS);

function boundedString(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

function itemField(field: string, index: number): string {
  return `${field}[${index}]`;
}

function validateThread(thread: unknown): void {
  if (thread === undefined) return;
  if (!thread || typeof thread !== "object" || !("kind" in thread)) {
    throw invalidRequest(FIELD.THREAD);
  }
  const target: Record<string, unknown> = { ...thread };
  switch (target.kind) {
    case PLUGIN_AGENT_LITE_THREAD_KIND.CURRENT:
      return;
    case PLUGIN_AGENT_LITE_THREAD_KIND.ID:
      if (!boundedString(target.threadId, LIMITS.ID_MAX_CHARS)) {
        throw invalidRequest(FIELD.THREAD_ID);
      }
      return;
    case PLUGIN_AGENT_LITE_THREAD_KIND.NEW:
      if (target.projectId != null && !boundedString(target.projectId, LIMITS.ID_MAX_CHARS)) {
        throw invalidRequest(FIELD.PROJECT_ID);
      }
      if (
        target.title !== undefined &&
        (typeof target.title !== "string" || target.title.length > LIMITS.THREAD_TITLE_MAX_CHARS)
      ) {
        throw invalidRequest(FIELD.TITLE);
      }
      return;
    default:
      throw invalidRequest(FIELD.THREAD);
  }
}

function validateSummon(summon: PluginAgentLiteSummon | undefined): void {
  if (summon === undefined) return;
  const { skills, capabilities } = summon;
  if (skills !== undefined) {
    if (!Array.isArray(skills) || skills.length > LIMITS.SUMMON_MAX_ITEMS) {
      throw invalidRequest(FIELD.SKILLS);
    }
    skills.forEach((skill: unknown, index) => {
      if (!boundedString(skill, LIMITS.SKILL_NAME_MAX_CHARS)) {
        throw invalidRequest(itemField(FIELD.SKILLS, index));
      }
    });
  }
  if (capabilities !== undefined) {
    if (!Array.isArray(capabilities) || capabilities.length > LIMITS.SUMMON_MAX_ITEMS) {
      throw invalidRequest(FIELD.CAPABILITIES);
    }
    capabilities.forEach((capability: unknown, index) => {
      const item: Record<string, unknown> =
        capability && typeof capability === "object" ? { ...capability } : {};
      const kindOk = typeof item.kind === "string" && CAPABILITY_KINDS.has(item.kind);
      if (!kindOk || !boundedString(item.target, LIMITS.CAPABILITY_TARGET_MAX_CHARS)) {
        throw invalidRequest(itemField(FIELD.CAPABILITIES, index));
      }
    });
  }
}

/** 校验一次发送请求；通过时返回去掉首尾空白的正文。 */
export function validateSendRequest(request: PluginAgentLiteSendRequest): string {
  const message: unknown = request.message;
  if (typeof message !== "string" || !message.trim()) throw invalidRequest(FIELD.MESSAGE);
  if (request.modelKey !== undefined && !boundedString(request.modelKey, LIMITS.ID_MAX_CHARS)) {
    throw invalidRequest(FIELD.MODEL_KEY);
  }
  validateThread(request.thread);
  validateSummon(request.summon);
  return message.trim();
}
