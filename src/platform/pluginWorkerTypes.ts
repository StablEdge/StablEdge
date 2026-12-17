/**
 * 插件 Worker / 全局 Worker 的 wire DTO 类型。
 *
 * **独立成模块的原因**：`platform/commands.ts` 的命令表要引用这些类型，而
 * `platform/pluginWorkers.ts`（调用侧）又要运行时引用 `CMD`。两边写在同一个文件里
 * 会形成 `commands -> pluginWorkers -> commands` 的依赖环——即便 commands 侧只用
 * inline type import，`madge --circular` 也不区分类型引用，`check:circular` 会红。
 *
 * 本模块只放类型，不 import 任何运行时模块（除同为类型的 generated/commands），
 * 因此可以被两侧同时引用而不成环。
 */
import type { PluginRecord, WorkerLayer } from "../generated/commands";

export type WorkerExecutionPolicy = "sandbox" | "trusted" | "unrestricted";

export interface GlobalWorkerResourceLimits {
  memory_mb: number;
  cpu_percent: number;
  max_concurrency: number;
}

export interface GlobalWorkerManifest {
  schema_version: number;
  service_id: string;
  name: string;
  version: string;
  api_version: string;
  protocol_version: string;
  entrypoint: string;
  runtime: string;
  singleton: boolean;
  methods: string[];
  permissions: string[];
  resource_limits: GlobalWorkerResourceLimits;
  /** 服务声明的执行档位；缺省按 sandbox。trusted 运行时与 sandbox 相同。 */
  execution_policy?: WorkerExecutionPolicy;
  platforms: string[];
  files: Record<string, string>;
  publisher: string;
  publisher_key_id: string;
  signature: string;
}

export interface GlobalWorkerServiceRecord {
  manifest: GlobalWorkerManifest;
  status: string;
}

export interface PluginWorkerManifest {
  id: string;
  entrypoint: string;
  protocol_version: string;
  isolation: string;
  activation: string;
  resource_limits: {
    memory_mb: number;
    cpu_percent: number;
    max_inflight: number;
  };
}

export interface PluginRequiredService {
  service_id: string;
  version: string;
  worker: string;
  optional: boolean;
}

export interface PluginRequestedPermission {
  permission: string;
  worker: string;
  optional: boolean;
  scope?: {
    domains?: string[];
    methods?: string[];
    paths?: string[];
  } | null;
}

export interface WorkerCaller {
  plugin_id: string;
  plugin_version: string;
  worker_id: string;
  worker_instance_id: string;
  workspace_id: string | null;
  workspace_instance_id: string | null;
  snapshot_version: number | null;
  skill_name: string | null;
  thread_id: string | null;
  stream_id: string | null;
  /**
   * 调用来源，只由宿主写入；前端传了也会被宿主丢弃并覆盖为 `surface`，所以构造调用方不用填。
   */
  origin?: WorkerCallerOrigin;
}

export type WorkerCallerOrigin = "agent" | "surface" | "channel" | "event" | "trigger" | "host";

export interface WorkerInvokeRequest {
  client_request_id: string | null;
  caller: WorkerCaller;
  service_id: string | null;
  method: string;
  params_json: string;
  policy: WorkerExecutionPolicy;
  timeout_ms: number | null;
}

export interface WorkerInvokeResult {
  request_id: string;
  result_json: string;
  duration_ms: number;
  service_id: string | null;
}

export interface WorkerRuntimeRecord {
  plugin_id: string;
  plugin_version: string;
  worker_id: string;
  instance_id: string | null;
  state: string;
  crash_count: number;
  last_error_code: string | null;
  updated_at: number;
}

export interface WorkerPluginRecord extends PluginRecord {
  manifest: PluginRecord["manifest"] & {
    workers?: PluginWorkerManifest[];
    required_services?: PluginRequiredService[];
    requested_permissions?: PluginRequestedPermission[];
  };
}

export interface WorkerAuditRecord {
  audit_id: string;
  request_id: string;
  plugin_id: string;
  plugin_version: string | null;
  worker_id: string | null;
  worker_instance_id: string | null;
  service_id: string | null;
  layer: WorkerLayer;
  method: string;
  policy: WorkerExecutionPolicy;
  status: string;
  error_code: string | null;
  duration_ms: number;
  created_at: number;
}
