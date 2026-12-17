import type { PluginWorkerIsolation, WorkerLayer } from "../../generated/commands";

/**
 * 工作室预览前端用到的宿主约定值，集中在这一处。生成代码里没有这些值的导出（只有
 * `WorkerLayer` 类型），所以在这里手写；每个值都必须与注明的 Rust 常量一致。
 */

/** 预览会话的保留插件 id。Rust：`src-tauri/src/plugin/layout.rs` `STUDIO_PREVIEW_PLUGIN_ID`。 */
export const STUDIO_PREVIEW_PLUGIN_ID = "__studio-preview";

/**
 * 预览「本电脑模式」确认审计行的保留插件 id。
 * Rust：`src-tauri/src/plugin/layout.rs` `STUDIO_PREVIEW_CONFIRM_PLUGIN_ID`。
 */
export const STUDIO_PREVIEW_CONFIRM_PLUGIN_ID = "__studio-preview-confirm";

/**
 * Worker 审计行的层级取值。类型直接引用生成的 `WorkerLayer`，取值与 Rust
 * `src-tauri/src/plugin_worker/types.rs` `WorkerLayer::as_str` 一致。
 */
export const WORKER_AUDIT_LAYER = {
  PLUGIN: "plugin",
  GLOBAL: "global",
  STUDIO_PREVIEW_CONFIRM: "studio_preview_confirm",
} as const satisfies Record<string, WorkerLayer>;

/** 确认行的 `method`。Rust：`src-tauri/src/plugin_studio/confirm_audit.rs` `CONFIRM_METHOD`。 */
export const STUDIO_PREVIEW_CONFIRM_METHOD = "studio.preview.local_mode_confirm";

/**
 * 确认行的两种 `status`。Rust：`src-tauri/src/plugin_studio/confirm_audit.rs`
 * `CONFIRM_STATUS_ALLOWED`、`CONFIRM_STATUS_ALLOWED_PC_CONTROL_ACTIVE`。
 */
export const STUDIO_PREVIEW_CONFIRM_STATUS = {
  ALLOWED: "allowed",
  ALLOWED_PC_CONTROL_ACTIVE: "allowed_pc_control_active",
} as const;

/**
 * 确认行判定「控制电脑最近有调用」的窗口（分钟）。Rust：`src-tauri/src/plugin_studio/confirm_audit.rs`
 * `PC_CONTROL_ACTIVE_WINDOW_MS`（5 分钟）。
 */
export const STUDIO_PREVIEW_PC_CONTROL_WINDOW_MINUTES = 5;

/** 宿主最多保留的确认行条数。Rust：`src-tauri/src/plugin_studio/confirm_audit.rs` `CONFIRM_ROWS_KEPT`。 */
export const STUDIO_PREVIEW_CONFIRM_ROWS_KEPT = 200;

/** 预览里拒绝不支持的能力时回给插件的错误文案（宿主侧与手册都按这句写，不要改）。 */
export const STUDIO_PREVIEW_UNAVAILABLE_MESSAGE = "unavailable in studio preview";

/** 预览界面会话本身的能力。Rust：`src-tauri/src/plugin/workspace/preview_surface.rs` `PREVIEW_SURFACE_CAPABILITY`。 */
export const STUDIO_PREVIEW_SURFACE_CAPABILITY = "ui.workspace";

/** 预览支持名单里的能力（Rust：`src-tauri/src/plugin_studio/preview_grants.rs`）。 */
export const STUDIO_PREVIEW_CAPABILITY = {
  STORAGE_KV: "storage.kv",
  STORAGE_BLOB: "storage.blob",
  NET_FETCH: "net.fetch",
  SYSTEM_METRICS_READ: "system.metrics.read",
  AGENT_TRIGGER: "agent.trigger",
  AGENT_CONTEXT: "agent.context",
  AGENT_EVENTS: "agent.events",
  UI_OPEN_EXTERNAL: "ui.open_external",
} as const;

/**
 * 预览界面可调的宿主服务 id → 所需能力。Rust：`src-tauri/src/plugin/codes.rs`
 * `SYSTEM_METRICS_SERVICE_ID`、`src-tauri/src/plugin/host_net.rs` `SERVICE_ID`。
 */
export const STUDIO_PREVIEW_HOST_SERVICE_CAPABILITY: Readonly<Record<string, string>> =
  Object.freeze({
    "host.system_metrics": STUDIO_PREVIEW_CAPABILITY.SYSTEM_METRICS_READ,
    "host.net_fetch": STUDIO_PREVIEW_CAPABILITY.NET_FETCH,
  });

/** 构造 Worker 调用时，不在本电脑模式名单里的 Worker 所用的隔离档（与 manifest 缺省一致）。 */
export const STUDIO_PREVIEW_SANDBOX_ISOLATION: PluginWorkerIsolation = "sandboxed_plugin";

/** 预览触发发给 Agent 的消息抬头，标明来自预览（正式路径不加前缀，来源由界面显示）。 */
export function studioPreviewTriggerHeader(pluginId: string): string {
  return `[插件预览 ${pluginId} 主动触发]`;
}
