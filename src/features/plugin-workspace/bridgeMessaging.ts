import type { PluginWorkspacePlacement } from "../../generated/commands";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
  PLUGIN_WORKSPACE_PROTOCOL_VERSION,
} from "../../generated/pluginWorkspaceProtocol";
import { logger } from "../../platform/log";
import type { WorkerExecutionPolicy } from "../../platform/pluginWorkers";
import {
  AGENT_SEND_BRIDGE_TIMEOUT_MS,
  DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS,
  MAX_PLUGIN_WORKER_TIMEOUT_MS,
  MIN_PLUGIN_WORKER_TIMEOUT_MS,
} from "./bridgeConstants";
import { WORKER_POLICY } from "./workerPolicy";

/** Bridge 出站报文与入参强校验；与 `bridgeValidation.ts`（入站信封）成对。 */

const INVALID_REQUEST = PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST;
/** Bridge 侧 deadline 到期；与 `PLUGIN_WORKER_TIMEOUT`（宿主等 Worker）是两层不同的超时。 */
const BRIDGE_TIMEOUT = PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_BRIDGE_TIMEOUT;

export function bridgeError(code: string, message: string) {
  return Object.assign(new Error(message), { code, retryable: false });
}

/**
 * 超限提示，须对所有方法成立：分块发送（plugin-creator `sdk-reference.md` 3.3）始终可用。
 * 给 Worker 传大数据也可以先 `storage.blob.put` 再只传 `blob_id`，Worker 用 `host.blob.read`
 * 分块读同插件界面存的 Blob；前提是 Worker 自己声明并获授 `storage.blob`。
 */
export const PAYLOAD_TOO_LARGE_HINT =
  "split large data into chunks and send them one request at a time (see sdk-reference.md 3.3); " +
  "to hand large data to a Worker you can also store it with storage.blob and pass only the blob_id, " +
  "which the Worker reads in chunks with host.blob.read if it declares and is granted storage.blob itself";

/** 单条桥请求超过体积上限；只回给已核对身份的本 surface 请求。 */
export function payloadTooLargeError(limitBytes: number) {
  return Object.assign(
    bridgeError(
      PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PAYLOAD_TOO_LARGE,
      `Bridge request exceeds the ${limitBytes}-byte limit for this method; ${PAYLOAD_TOO_LARGE_HINT}`,
    ),
    { details: { limit_bytes: limitBytes } },
  );
}

export function postBridgeResponse(
  iframe: HTMLIFrameElement | null,
  active: { instance_id: string },
  requestId: string,
  result: unknown,
) {
  iframe?.contentWindow?.postMessage(
    {
      protocol_version: PLUGIN_WORKSPACE_PROTOCOL_VERSION,
      instance_id: active.instance_id,
      request_id: requestId,
      ok: true,
      result,
    },
    "*",
  );
}

export function postBridgeError(
  iframe: HTMLIFrameElement | null,
  active: { instance_id: string },
  requestId: string,
  error: unknown,
) {
  const value = error as {
    code?: string;
    message?: string;
    retryable?: boolean;
    details?: Record<string, unknown>;
  };
  if (!value.code) {
    // 不带 code 的宿主异常只能报成 INVALID_REQUEST，插件端看不出原因；原始 message 留进 host.log。
    logger.warn("[plugin-bridge] uncoded host error reported as INVALID_REQUEST", {
      requestId,
      message: value.message ?? String(error),
    });
  }
  iframe?.contentWindow?.postMessage(
    {
      protocol_version: PLUGIN_WORKSPACE_PROTOCOL_VERSION,
      instance_id: active.instance_id,
      request_id: requestId,
      ok: false,
      error: {
        code: value.code ?? INVALID_REQUEST,
        message: value.message ?? String(error),
        retryable: value.retryable ?? false,
        ...(value.details ? { details: value.details } : {}),
      },
    },
    "*",
  );
}

export function postBridgeEvent(
  iframe: HTMLIFrameElement | null,
  active: { instance_id: string },
  event: string,
  payload: unknown,
) {
  iframe?.contentWindow?.postMessage(
    {
      protocol_version: PLUGIN_WORKSPACE_PROTOCOL_VERSION,
      instance_id: active.instance_id,
      event,
      payload,
    },
    "*",
  );
}

/** `worker.status` 返回的状态；与 `plugin/sdk/workspace.ts` 的 `PluginWorkerRequestState` 同形。 */
export type WorkerRequestState =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "unknown";

/**
 * 把宿主审计记录翻译成 `worker.status` 的 state。
 *
 * 审计缺失有两种截然不同的原因：调用刚被 bridge 接收、宿主还没写 started
 * （`pending` 为真）→ `queued`；request_id 根本没经过本 Surface → `unknown`。
 * 旧实现把两者都报成 `failed`，探测器把"刚发出"读成"已失败"。
 */
export function workerRequestState(
  audit: { status: string } | null | undefined,
  pending: boolean,
): WorkerRequestState {
  if (!audit) return pending ? "queued" : "unknown";
  if (audit.status === "started") return "running";
  if (audit.status === "succeeded" || audit.status === "failed" || audit.status === "cancelled") {
    return audit.status;
  }
  return "unknown";
}

/** `runtime.*` 走 Agent 运行时，模型调用可能很长。 */
export const RUNTIME_OPERATION_TIMEOUT_MS = 15 * 60_000;
/** 宿主业务超时后还要做一次活性探测再回错；bridge deadline 必须留出这段余量，
 *  否则插件永远只看到 `PLUGIN_WORKSPACE_BRIDGE_TIMEOUT`，看不到 Host 的 TIMEOUT / UNRESPONSIVE。 */
export const WORKER_TIMEOUT_SLACK_MS = 5_000;

/** 要等宿主受理一轮 Agent 才返回的方法，时限见 {@link AGENT_SEND_BRIDGE_TIMEOUT_MS}。 */
const AGENT_SEND_METHODS: ReadonlySet<string> = new Set<string>([
  PLUGIN_WORKSPACE_METHOD.AGENT_LITE_SEND,
  PLUGIN_WORKSPACE_METHOD.AGENT_TRIGGER,
]);

/**
 * 单个 bridge 请求的 deadline。
 *
 * 旧实现对所有 `worker.invoke` 一律 30s，插件传 `timeout_ms: 60_000` 时宿主还在等，
 * bridge 已经先拒绝——`timeout_ms` 形同虚设。现在按插件声明的 deadline 加余量。
 */
export function bridgeDeadlineMs(method: string, params: Record<string, unknown>): number {
  if (AGENT_SEND_METHODS.has(method)) return AGENT_SEND_BRIDGE_TIMEOUT_MS;
  if (method !== PLUGIN_WORKSPACE_METHOD.WORKER_INVOKE) return DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS;
  if (typeof params.operation === "string" && params.operation.startsWith("runtime.")) {
    return RUNTIME_OPERATION_TIMEOUT_MS;
  }
  const requested =
    typeof params.timeout_ms === "number"
      ? Math.min(
          MAX_PLUGIN_WORKER_TIMEOUT_MS,
          Math.max(MIN_PLUGIN_WORKER_TIMEOUT_MS, params.timeout_ms),
        )
      : DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS;
  return requested + WORKER_TIMEOUT_SLACK_MS;
}

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(
      () => reject(bridgeError(BRIDGE_TIMEOUT, "Bridge request timed out")),
      timeoutMs,
    );
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw bridgeError(INVALID_REQUEST, `${field} must be a string`);
  }
  return value;
}

export function requiredObject(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw bridgeError(INVALID_REQUEST, `${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

export function requiredPlacement(value: unknown): PluginWorkspacePlacement {
  if (value !== "replace_files" && value !== "replace_editor" && value !== "replace_both") {
    throw bridgeError(INVALID_REQUEST, "placement is invalid");
  }
  return value;
}

/** 插件显式给的 policy 校验后原样使用；未给（undefined / null）时用 `fallback`。 */
export function requiredWorkerPolicy(
  value: unknown,
  fallback: WorkerExecutionPolicy = WORKER_POLICY.SANDBOX,
): WorkerExecutionPolicy {
  if (value === undefined || value === null) return fallback;
  if (
    value !== WORKER_POLICY.SANDBOX &&
    value !== WORKER_POLICY.TRUSTED &&
    value !== WORKER_POLICY.UNRESTRICTED
  ) {
    throw bridgeError(INVALID_REQUEST, "worker policy is invalid");
  }
  return value;
}
