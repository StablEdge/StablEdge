/**
 * 插件发起的 Agent Lite 轮次的来源（Q459 接口契约 §6 `plugin_origin`）。
 *
 * 只有插件发送通路会带它；带它的一轮固定按 Agent Lite 发（`chat_mode="agent"`、非 Harness、
 * 非任务、非专注），不提交暂存切档、不消费挂起的模式边界、不改对话档位。宿主按 `instance_id`
 * 复核会话，并以会话为准覆盖 `plugin_id` / `surface_kind`。
 */

/** 发起插件所在的界面；值与宿主 / sidecar 的 `surface_kind` 一致。 */
export const PLUGIN_ORIGIN_SURFACE = {
  WORKSPACE: "workspace",
  PAGE: "page",
  WINDOW: "window",
} as const;
export type PluginOriginSurface =
  (typeof PLUGIN_ORIGIN_SURFACE)[keyof typeof PLUGIN_ORIGIN_SURFACE];

/** 插件来源轮次固定使用的 UI 档位（Agent Lite，wire `chat_mode="agent"`）。 */
export const PLUGIN_ORIGIN_CHAT_MODE = "agent" as const;

/** 用户段 metadata 里记插件来源的键，供界面显示「由插件发起」。 */
export const META_PLUGIN_ORIGIN = "pluginOrigin";

/** `SendMessageOptions.pluginOrigin`：前端内部形状。 */
export interface PluginOriginRef {
  pluginId: string;
  /** 发起这一轮的界面实例；宿主据此查会话。 */
  instanceId: string;
  /** 本轮 id（`agent.lite.send` 返回的 `run_id`，也是审计主键）。 */
  runId: string;
  surfaceKind: PluginOriginSurface;
}

/** 请求体里的 `plugin_origin`（snake_case，契约 §6）。 */
export interface PluginOriginWire {
  plugin_id: string;
  instance_id: string;
  run_id: string;
  surface_kind: PluginOriginSurface;
}

/** 用户段 metadata 里记下的来源：实例 id 只在会话期间有效，不落盘。 */
export interface PluginOriginSegmentMeta {
  pluginId: string;
  runId: string;
  surfaceKind: PluginOriginSurface;
}

/**
 * 请求体里追加的字段：没有来源时为空对象（请求形状与以前完全一致）。返回的对象供展开进
 * `startAgentStream` 的请求字面量。
 */
export function pluginOriginWire(origin: PluginOriginRef | undefined): {
  plugin_origin?: PluginOriginWire;
} {
  if (!origin) return {};
  return {
    plugin_origin: {
      plugin_id: origin.pluginId,
      instance_id: origin.instanceId,
      run_id: origin.runId,
      surface_kind: origin.surfaceKind,
    },
  };
}

/**
 * 用户段 metadata 里记「点插件示例卡发出」的键。这一轮是用户自己发的普通消息（宿主已复核
 * agent.trigger），不带 `plugin_origin`、不进插件发起审计，只让界面标出来源。
 */
export const META_STARTER_ORIGIN = "starterOrigin";

/** `SendMessageOptions.starterOrigin` 与用户段 metadata 同形；插件名按发送时的语言记下。 */
export interface StarterOriginMeta {
  pluginId: string;
  pluginName: string;
  cardId: string;
}

/** 用户段 metadata 片段：没有来源时不写键。 */
export function starterOriginMetadata(origin: StarterOriginMeta | undefined): {
  [META_STARTER_ORIGIN]?: StarterOriginMeta;
} {
  return origin ? { [META_STARTER_ORIGIN]: { ...origin } } : {};
}

/** 用户段 metadata 片段：没有来源时不写键。 */
export function pluginOriginMetadata(origin: PluginOriginRef | undefined): {
  [META_PLUGIN_ORIGIN]?: PluginOriginSegmentMeta;
} {
  if (!origin) return {};
  return {
    [META_PLUGIN_ORIGIN]: {
      pluginId: origin.pluginId,
      runId: origin.runId,
      surfaceKind: origin.surfaceKind,
    },
  };
}
