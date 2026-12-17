/**
 * 插件发起 Agent Lite 的错误：`kind` 是本模块枚举（`PLUGIN_AGENT_LITE_ERROR_KIND`），bridge 线
 * 映射成契约 §5 的 `PLUGIN_AGENT_LITE_*` 错误码；`details.reason` 带前端原因或宿主原因码。
 */
import { PLUGIN_AGENT_LITE_ERROR_KIND, PLUGIN_AGENT_LITE_ERROR_MESSAGE } from "./constants";
import type { PluginAgentLiteErrorDetails, PluginAgentLiteErrorKind } from "./types";

const KIND = PLUGIN_AGENT_LITE_ERROR_KIND;
const MESSAGE = PLUGIN_AGENT_LITE_ERROR_MESSAGE;

const MESSAGE_BY_KIND: Record<PluginAgentLiteErrorKind, string> = {
  [KIND.THREAD_NOT_FOUND]: MESSAGE.THREAD_NOT_FOUND,
  [KIND.PROJECT_NOT_FOUND]: MESSAGE.PROJECT_NOT_FOUND,
  [KIND.MODEL_NOT_ALLOWED]: MESSAGE.MODEL_NOT_ALLOWED,
  [KIND.REJECTED]: MESSAGE.REJECTED,
  [KIND.UNAVAILABLE]: MESSAGE.UNAVAILABLE,
  [KIND.INVALID_REQUEST]: MESSAGE.INVALID_REQUEST,
  [KIND.RUN_FAILED]: MESSAGE.RUN_FAILED,
};

export class PluginAgentLiteError extends Error {
  readonly kind: PluginAgentLiteErrorKind;
  readonly details: PluginAgentLiteErrorDetails;

  constructor(kind: PluginAgentLiteErrorKind, details: PluginAgentLiteErrorDetails = {}) {
    super(MESSAGE_BY_KIND[kind]);
    this.name = "PluginAgentLiteError";
    this.kind = kind;
    this.details = details;
  }

  static is(error: unknown): error is PluginAgentLiteError {
    return error instanceof PluginAgentLiteError;
  }
}

export function invalidRequest(field: string): PluginAgentLiteError {
  return new PluginAgentLiteError(PLUGIN_AGENT_LITE_ERROR_KIND.INVALID_REQUEST, { field });
}

/** 错误转事件里用的字段（failed / rejected 事件共用）。 */
export function errorEventFields(error: PluginAgentLiteError): {
  kind: PluginAgentLiteErrorKind;
  message: string;
  details: PluginAgentLiteErrorDetails;
} {
  return { kind: error.kind, message: error.message, details: error.details };
}
