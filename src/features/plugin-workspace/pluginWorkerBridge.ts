import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import { invokePluginAiRuntime } from "../../platform/pluginWorkspace";
import {
  cancelPluginWorker,
  getPluginWorkerStatus,
  invokePluginWorker,
  type PluginRequiredService,
  type PluginWorkerManifest,
  type WorkerExecutionPolicy,
} from "../../platform/pluginWorkers";
import { MAX_PLUGIN_WORKER_TIMEOUT_MS, MIN_PLUGIN_WORKER_TIMEOUT_MS } from "./bridgeConstants";
import {
  bridgeError,
  requiredString,
  requiredWorkerPolicy,
  workerRequestState,
} from "./bridgeMessaging";
import type { BridgeEnvelope } from "./bridgeValidation";
import type { AvailablePluginWorkspace } from "./pluginWorkspaceCatalog";
import { localizeRuntimeError } from "./runtimeErrors";
import { defaultBridgeWorkerPolicy } from "./workerPolicy";

/**
 * Bridge 的 Worker 三件套（`worker.invoke` / `worker.status` / `worker.cancel`）。
 * 与出现位置无关：侧栏面板、窗口壳页、整页共用；顶栏只复用调用构造与结果整形。
 */

type InvokeWorkerRequest = Parameters<typeof invokePluginWorker>[0];
type InvokeWorkerResult = Awaited<ReturnType<typeof invokePluginWorker>>;

const RUNTIME_OPERATION_PREFIX = "runtime.";
const RUNTIME_AI_CAPABILITY = "runtime.ai";

export function clientRequestId(params: Record<string, unknown>): string {
  return typeof params.client_request_id === "string"
    ? params.client_request_id
    : crypto.randomUUID();
}

/** 插件请求的 Worker 超时，夹到宿主允许的区间；未给时交宿主默认。 */
export function workerTimeoutMs(params: Record<string, unknown>): number | null {
  return typeof params.timeout_ms === "number"
    ? Math.min(
        MAX_PLUGIN_WORKER_TIMEOUT_MS,
        Math.max(MIN_PLUGIN_WORKER_TIMEOUT_MS, params.timeout_ms),
      )
    : null;
}

export function workerInvokeResult(result: InvokeWorkerResult) {
  return {
    request_id: result.request_id,
    output: JSON.parse(result.result_json) as unknown,
    duration_ms: result.duration_ms,
    service_id: result.service_id,
  };
}

export type WorkerCaller = InvokeWorkerRequest["caller"];

/**
 * Worker 三件套实际读取的插件定义字段。已安装插件的 {@link AvailablePluginWorkspace} 天然满足；
 * 工作室预览没有完整定义，按预览会话只构造这几项。
 */
export type WorkerBridgeDefinition = Pick<
  AvailablePluginWorkspace,
  "pluginId" | "pluginVersion" | "agentIntegration"
> & {
  capabilities: readonly string[];
  workers: ReadonlyArray<Pick<PluginWorkerManifest, "id" | "isolation">>;
  requiredServices: ReadonlyArray<Pick<PluginRequiredService, "service_id" | "worker">>;
};

/** 一次 Worker 调用所在 surface 的身份（来自 bridge 已核对的 instance）。 */
export interface WorkerBridgeSurface {
  instanceId: string;
  workspaceId: string;
  definition: WorkerBridgeDefinition;
  /** 已发出但宿主还没写 started 审计的调用；`worker.status` 据此区分 queued / unknown。 */
  pendingRequests: Set<string>;
  snapshotVersion: () => number | null;
}

/** 处理 Worker 方法；不是 Worker 方法时返回 `{ handled: false }` 让调用方继续派发。 */
export async function handleWorkerBridgeMethod(
  envelope: BridgeEnvelope,
  surface: WorkerBridgeSurface,
): Promise<{ handled: boolean; result?: unknown }> {
  switch (envelope.method) {
    case PLUGIN_WORKSPACE_METHOD.WORKER_INVOKE:
      return { handled: true, result: await invokeWorker(envelope.params, surface) };
    case PLUGIN_WORKSPACE_METHOD.WORKER_STATUS: {
      const requestId = requiredString(envelope.params.request_id, "request_id");
      const audit = await getPluginWorkerStatus(requestId);
      return {
        handled: true,
        result: {
          request_id: requestId,
          state: workerRequestState(audit, surface.pendingRequests.has(requestId)),
          error: audit?.error_code
            ? { code: audit.error_code, message: audit.error_code }
            : undefined,
        },
      };
    }
    case PLUGIN_WORKSPACE_METHOD.WORKER_CANCEL: {
      const requestId = requiredString(envelope.params.request_id, "request_id");
      return {
        handled: true,
        result: { request_id: requestId, cancelled: await cancelPluginWorker(requestId) },
      };
    }
    default:
      return { handled: false };
  }
}

async function invokeWorker(
  params: Record<string, unknown>,
  surface: WorkerBridgeSurface,
): Promise<unknown> {
  const { definition, instanceId } = surface;
  const workerId = requiredString(params.worker_id, "worker_id");
  const worker = definition.workers.find((entry) => entry.id === workerId);
  if (!worker) {
    throw bridgeError(
      PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
      "worker is not declared by the active plugin",
    );
  }
  const operation = requiredString(params.operation, "operation");
  if (operation.startsWith(RUNTIME_OPERATION_PREFIX)) {
    if (!definition.capabilities.includes(RUNTIME_AI_CAPABILITY)) {
      throw bridgeError(
        PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
        "runtime.ai capability is not granted",
      );
    }
    const startedAt = performance.now();
    const output = await invokePluginAiRuntime(instanceId, operation, params.input ?? null).catch(
      (error: unknown) => {
        throw localizeRuntimeError(error);
      },
    );
    return {
      request_id: clientRequestId(params),
      output,
      duration_ms: Math.round(performance.now() - startedAt),
      service_id: null,
    };
  }
  const serviceId = typeof params.service_id === "string" ? params.service_id : null;
  if (
    serviceId &&
    !definition.requiredServices.some(
      (service) => service.service_id === serviceId && service.worker === workerId,
    )
  ) {
    throw bridgeError(
      PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKER_DEPENDENCY_MISSING,
      "service is not declared for this worker",
    );
  }
  const policy: WorkerExecutionPolicy = requiredWorkerPolicy(
    params.policy,
    defaultBridgeWorkerPolicy(worker, serviceId),
  );
  const requestId = clientRequestId(params);
  surface.pendingRequests.add(requestId);
  try {
    const result = await invokePluginWorker({
      client_request_id: requestId,
      caller: {
        plugin_id: definition.pluginId,
        plugin_version: definition.pluginVersion,
        worker_id: workerId,
        worker_instance_id: instanceId,
        workspace_id: surface.workspaceId,
        workspace_instance_id: instanceId,
        snapshot_version: surface.snapshotVersion(),
        skill_name: definition.agentIntegration ? `plugin.${definition.pluginId}` : null,
        thread_id: null,
        stream_id: null,
      },
      service_id: serviceId,
      method: operation,
      params_json: JSON.stringify(params.input ?? null),
      policy,
      timeout_ms: workerTimeoutMs(params),
    });
    return workerInvokeResult(result);
  } finally {
    surface.pendingRequests.delete(requestId);
  }
}
