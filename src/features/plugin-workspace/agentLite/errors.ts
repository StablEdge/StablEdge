/**
 * 引擎错误 → bridge 错误（契约 §5、§10 第 3、5 条）。
 *
 * - 错误码：引擎的 `kind` 映射成 `PLUGIN_AGENT_LITE_*`；参数不合法是 `PLUGIN_WORKSPACE_INVALID_REQUEST`；
 *   受理后出错（`run_failed`）和认不出的种类是 `PLUGIN_WORKSPACE_REQUEST_FAILED`。
 * - `details`：只留 `reason`、`host_error_code`、`field` 三个字段，值必须是代码式短字符串，否则丢弃。
 * - 不是引擎抛的错误（例如宿主转存截图时的拒绝）原样抛给插件。
 */
import { PLUGIN_WORKSPACE_ERROR } from "../../../generated/pluginWorkspaceProtocol";
import {
  PLUGIN_AGENT_LITE_ERROR_KIND as KIND,
  PluginAgentLiteError,
  type PluginAgentLiteErrorDetails,
} from "../../plugin-agent-lite";
import { bridgeError } from "../bridgeMessaging";
import {
  AGENT_CAPABILITY,
  AGENT_LITE_DETAIL_CODE_PATTERN,
  AGENT_LITE_INVALID_PARAM_MESSAGE,
} from "./constants";

const ERROR = PLUGIN_WORKSPACE_ERROR;

const CODE_BY_KIND: ReadonlyMap<string, string> = new Map<string, string>([
  [KIND.THREAD_NOT_FOUND, ERROR.PLUGIN_AGENT_LITE_THREAD_NOT_FOUND],
  [KIND.PROJECT_NOT_FOUND, ERROR.PLUGIN_AGENT_LITE_PROJECT_NOT_FOUND],
  [KIND.MODEL_NOT_ALLOWED, ERROR.PLUGIN_AGENT_LITE_MODEL_NOT_ALLOWED],
  [KIND.REJECTED, ERROR.PLUGIN_AGENT_LITE_REJECTED],
  [KIND.UNAVAILABLE, ERROR.PLUGIN_AGENT_LITE_UNAVAILABLE],
  [KIND.INVALID_REQUEST, ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST],
  [KIND.RUN_FAILED, ERROR.PLUGIN_WORKSPACE_REQUEST_FAILED],
]);

/** 给插件的 `details`（snake_case）。 */
export interface AgentBridgeErrorDetails {
  reason?: string;
  host_error_code?: string;
  field?: string;
}

/** 引擎错误种类对应的 bridge 错误码。 */
export function agentLiteErrorCode(kind: string): string {
  return CODE_BY_KIND.get(kind) ?? ERROR.PLUGIN_WORKSPACE_REQUEST_FAILED;
}

function codeLike(value: unknown): string | undefined {
  return typeof value === "string" && AGENT_LITE_DETAIL_CODE_PATTERN.test(value)
    ? value
    : undefined;
}

/** 引擎的 `details` 转成给插件的三个字段；一个都不剩时返回 undefined。 */
export function agentBridgeDetails(
  details: PluginAgentLiteErrorDetails,
): AgentBridgeErrorDetails | undefined {
  const reason = codeLike(details.reason);
  const hostErrorCode = codeLike(details.hostErrorCode);
  const field = codeLike(details.field);
  if (reason === undefined && hostErrorCode === undefined && field === undefined) return undefined;
  return {
    ...(reason === undefined ? {} : { reason }),
    ...(hostErrorCode === undefined ? {} : { host_error_code: hostErrorCode }),
    ...(field === undefined ? {} : { field }),
  };
}

/** 带可选 `details` 的 bridge 错误（`postBridgeError` 会把 `details` 一并回给插件）。 */
export function agentBridgeError(code: string, message: string, details?: AgentBridgeErrorDetails) {
  const error = bridgeError(code, message);
  return details ? Object.assign(error, { details }) : error;
}

/** 参数不合法：`details.field` 写契约里的字段名。 */
export function invalidAgentParam(field: string) {
  return agentBridgeError(
    ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
    AGENT_LITE_INVALID_PARAM_MESSAGE,
    agentBridgeDetails({ field }),
  );
}

/** 界面实例没有这项权限。 */
export function agentCapabilityDenied(capability: string) {
  return bridgeError(
    ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
    `${capability} capability is not granted`,
  );
}

/** 这种界面不支持截图附件（整页、窗口，契约 §3.1、§10 第 10 条）。 */
export function agentCaptureUnavailable() {
  return bridgeError(
    ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
    `${AGENT_CAPABILITY.CAPTURE} is unavailable in this surface`,
  );
}

/** 引擎错误换成 bridge 错误；别的错误原样返回。 */
export function toAgentBridgeError(error: unknown): unknown {
  if (!PluginAgentLiteError.is(error)) return error;
  return agentBridgeError(
    agentLiteErrorCode(error.kind),
    error.message,
    agentBridgeDetails(error.details),
  );
}
