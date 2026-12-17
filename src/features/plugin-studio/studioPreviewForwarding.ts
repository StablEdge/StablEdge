import type { PluginWorkspaceSession, StudioPreviewSession } from "../../generated/commands";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import {
  openPluginWorkspaceExternal,
  publishPluginWorkspaceContext,
} from "../../platform/pluginWorkspace";
import { bridgeError, requiredObject, requiredString } from "../plugin-workspace/bridgeMessaging";
import type { BridgeEnvelope } from "../plugin-workspace/bridgeValidation";
import { invokePluginHostServiceFromBridge } from "../plugin-workspace/pluginHostServiceBridge";
import {
  handleWorkerBridgeMethod,
  type WorkerBridgeDefinition,
} from "../plugin-workspace/pluginWorkerBridge";
import { WORKER_ISOLATION_DEV_UNRESTRICTED } from "../plugin-workspace/workerPolicy";
import type { StudioPreviewAgentTrigger } from "./studioPreviewAgentTrigger";
import {
  STUDIO_PREVIEW_CAPABILITY,
  STUDIO_PREVIEW_HOST_SERVICE_CAPABILITY,
  STUDIO_PREVIEW_SANDBOX_ISOLATION,
  STUDIO_PREVIEW_SURFACE_CAPABILITY,
  STUDIO_PREVIEW_UNAVAILABLE_MESSAGE,
} from "./studioPreviewConstants";
import { studioPreviewBlobCall, studioPreviewKvCall } from "./studioPreviewStorage";

/**
 * 预览界面的能力转发：按宿主授予预览界面的能力（`granted_capabilities`）把调用转给宿主，
 * 前端只挡「没授予」和「预览不支持」两类，其余判定（会话是否有效、Worker 登记、本电脑模式
 * 勾选、网址确认等）一律交宿主，宿主的拒绝原样回给插件。
 */

const PERMISSION_DENIED = PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED;
const RUNTIME_OPERATION_PREFIX = "runtime.";

const WORKER_METHODS: ReadonlySet<string> = new Set<string>([
  PLUGIN_WORKSPACE_METHOD.WORKER_INVOKE,
  PLUGIN_WORKSPACE_METHOD.WORKER_STATUS,
  PLUGIN_WORKSPACE_METHOD.WORKER_CANCEL,
]);

export interface StudioPreviewForwardContext {
  preview: StudioPreviewSession;
  session: PluginWorkspaceSession;
  /** 宿主授予预览界面的能力。 */
  granted: readonly string[];
  /** 启动前校验报告里全部本电脑模式 Worker（不是勾选结果，勾选由宿主判定）。 */
  localModeWorkers: readonly string[];
  pendingWorkerRequests: Set<string>;
  /** 最近一次 `context.publish` 得到的版本，Worker 调用随附。 */
  snapshot: { version: number | null };
  agentTrigger: () => StudioPreviewAgentTrigger | null;
}

export type StudioPreviewForwardResult = { handled: false } | { handled: true; result: unknown };

/** 宿主授予预览界面的能力；宿主没写（旧宿主）时只有界面本身的能力。 */
export function studioPreviewGrantedCapabilities(preview: StudioPreviewSession): string[] {
  return preview.granted_capabilities
    ? [...preview.granted_capabilities]
    : [STUDIO_PREVIEW_SURFACE_CAPABILITY];
}

export function unavailableInPreview(): Error {
  return bridgeError(PERMISSION_DENIED, STUDIO_PREVIEW_UNAVAILABLE_MESSAGE);
}

function requireCapability(context: StudioPreviewForwardContext, capability: string): void {
  if (!context.granted.includes(capability)) {
    throw bridgeError(PERMISSION_DENIED, `${capability} capability is not granted`);
  }
}

/**
 * 按请求的 worker_id 临时拼一条 Worker：在本电脑模式名单里就按 `dev_unrestricted` 声明
 * （缺省请求 unrestricted 档，勾没勾由宿主判），否则按沙箱。不放 `runtime.ai`，不带服务依赖。
 * 未声明的 Worker 也照样转给宿主，由宿主按预览包 manifest 拒绝。
 */
function previewWorkerDefinition(
  context: StudioPreviewForwardContext,
  params: Record<string, unknown>,
): WorkerBridgeDefinition {
  const workerId = typeof params.worker_id === "string" ? params.worker_id : null;
  const isolation = (id: string) =>
    context.localModeWorkers.includes(id)
      ? WORKER_ISOLATION_DEV_UNRESTRICTED
      : STUDIO_PREVIEW_SANDBOX_ISOLATION;
  return {
    pluginId: context.session.plugin_id,
    pluginVersion: context.preview.version,
    agentIntegration: null,
    capabilities: [],
    requiredServices: [],
    workers: workerId === null ? [] : [{ id: workerId, isolation: isolation(workerId) }],
  };
}

async function forwardWorker(
  envelope: BridgeEnvelope,
  context: StudioPreviewForwardContext,
): Promise<unknown> {
  const { params } = envelope;
  if (envelope.method === PLUGIN_WORKSPACE_METHOD.WORKER_INVOKE) {
    const operation = typeof params.operation === "string" ? params.operation : "";
    if (typeof params.service_id === "string" || operation.startsWith(RUNTIME_OPERATION_PREFIX)) {
      throw unavailableInPreview();
    }
  }
  const outcome = await handleWorkerBridgeMethod(envelope, {
    instanceId: context.session.instance_id,
    workspaceId: context.session.workspace_id,
    definition: previewWorkerDefinition(context, params),
    pendingRequests: context.pendingWorkerRequests,
    snapshotVersion: () => context.snapshot.version,
  });
  return outcome.result ?? null;
}

function forwardHostService(
  params: Record<string, unknown>,
  context: StudioPreviewForwardContext,
): Promise<unknown> {
  const serviceId = requiredString(params.service_id, "service_id");
  if (!Object.hasOwn(STUDIO_PREVIEW_HOST_SERVICE_CAPABILITY, serviceId)) {
    throw unavailableInPreview();
  }
  requireCapability(context, STUDIO_PREVIEW_HOST_SERVICE_CAPABILITY[serviceId]);
  return invokePluginHostServiceFromBridge(
    context.session.plugin_id,
    params,
    context.session.instance_id,
  );
}

async function forwardOther(
  envelope: BridgeEnvelope,
  context: StudioPreviewForwardContext,
): Promise<StudioPreviewForwardResult> {
  const { params } = envelope;
  const instanceId = context.session.instance_id;
  switch (envelope.method) {
    case PLUGIN_WORKSPACE_METHOD.HOST_SERVICE_INVOKE:
      return { handled: true, result: await forwardHostService(params, context) };
    case PLUGIN_WORKSPACE_METHOD.CONTEXT_PUBLISH: {
      requireCapability(context, STUDIO_PREVIEW_CAPABILITY.AGENT_CONTEXT);
      const snapshot = await publishPluginWorkspaceContext(
        instanceId,
        requiredObject(params.snapshot, "snapshot"),
      );
      context.snapshot.version = snapshot.version;
      return { handled: true, result: { version: snapshot.version } };
    }
    case PLUGIN_WORKSPACE_METHOD.EVENTS_EMIT:
      // 预览不把插件事件转给宿主窗口：同 id 的已安装插件的监听方分不出来源。
      requireCapability(context, STUDIO_PREVIEW_CAPABILITY.AGENT_EVENTS);
      requiredString(params.name, "name");
      return { handled: true, result: null };
    case PLUGIN_WORKSPACE_METHOD.UI_OPEN_EXTERNAL:
      // user_activated 已在 PluginSurfaceHost 的收消息入口按浏览器激活状态改写，这里照正式路径读。
      requireCapability(context, STUDIO_PREVIEW_CAPABILITY.UI_OPEN_EXTERNAL);
      await openPluginWorkspaceExternal(
        instanceId,
        requiredString(params.url, "url"),
        params.user_activated === true,
      );
      return { handled: true, result: null };
    case PLUGIN_WORKSPACE_METHOD.AGENT_TRIGGER: {
      requireCapability(context, STUDIO_PREVIEW_CAPABILITY.AGENT_TRIGGER);
      const trigger = context.agentTrigger();
      if (!trigger) {
        throw bridgeError(
          PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_NOT_ACTIVE,
          "studio preview is no longer active",
        );
      }
      return { handled: true, result: await trigger.trigger(params) };
    }
    default:
      return { handled: false };
  }
}

/** 转发预览支持名单里的方法；不在名单里的返回 `{ handled: false }`，由调用方按不支持拒绝。 */
export async function forwardStudioPreviewMethod(
  envelope: BridgeEnvelope,
  context: StudioPreviewForwardContext,
): Promise<StudioPreviewForwardResult> {
  const kv = studioPreviewKvCall(envelope.method);
  if (kv) {
    requireCapability(context, STUDIO_PREVIEW_CAPABILITY.STORAGE_KV);
    return { handled: true, result: await kv(envelope.params, context.session.instance_id) };
  }
  const blob = studioPreviewBlobCall(envelope.method);
  if (blob) {
    requireCapability(context, STUDIO_PREVIEW_CAPABILITY.STORAGE_BLOB);
    return { handled: true, result: await blob(envelope.params, context.session.instance_id) };
  }
  if (WORKER_METHODS.has(envelope.method)) {
    return { handled: true, result: await forwardWorker(envelope, context) };
  }
  return forwardOther(envelope, context);
}
