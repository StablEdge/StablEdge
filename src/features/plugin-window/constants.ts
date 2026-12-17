import type { PluginWindowChrome } from "../../generated/commands";

/** manifest `contributions.windows[].chrome` 的取值（与 Rust `PluginWindowChrome` serde 名一致）。 */
export const PLUGIN_WINDOW_CHROME = {
  APP: "app",
  FRAMELESS: "none",
  SYSTEM: "system",
} as const satisfies Record<string, PluginWindowChrome>;

/** `none` 外壳右上角的宿主热区边长（px，方案 §8）：在 iframe 之上，插件无法遮挡。 */
export const PLUGIN_WINDOW_CLOSE_HOTSPOT_PX = 20;

/** 鼠标进入热区后多久显示关闭角标（方案 §7.1）。 */
export const PLUGIN_WINDOW_CLOSE_HOVER_DELAY_MS = 300;

/** 壳页淡入 / 淡出时长（ms）。 */
export const PLUGIN_WINDOW_FADE_MS = 180;

/**
 * 壳页等插件 `bridge.ready` 的上限（ms），到点直接淡入，不等从不调 `ready()` 的插件。
 * 比宿主兜底（Rust `reveal_gate::REVEAL_FALLBACK` = 2000 ms）短，正常情况总是壳页先显示。
 */
export const PLUGIN_WINDOW_READY_TIMEOUT_MS = 1500;

/** `plugin_window_changed.state`。 */
export const PLUGIN_WINDOW_STATE = {
  OPENED: "opened",
  CLOSED: "closed",
  FOCUSED: "focused",
  BLURRED: "blurred",
} as const;

/**
 * 窗口没有布局树位置；`handlePluginDataBridge` 的 leafId 只给 `agent.trigger` 用，
 * 而 Agent 方法在派发前已被拒绝，放一个不会出现在布局树里的占位值。
 */
export const PLUGIN_WINDOW_LEAF_PLACEHOLDER = "plugin-window";

/**
 * 下发给窗口的授权去掉 Agent 能力（宿主 `surface_denies` 同一规则）；经中继由宿主复核的
 * `agent.lite` / `agent.trigger` 例外（`relay/relayConstants.ts`）。
 */
export const PLUGIN_WINDOW_AGENT_CAPABILITY_PREFIX = "agent.";

export const PLUGIN_WINDOW_LOG_TAG = "[plugin-window]";

/** 插件入口开窗失败提示（系统提醒）的 id 前缀，后接 pluginId：同一插件连点只留一条。 */
export const PLUGIN_ENTRY_NOTICE_ID_PREFIX = "plugin-window:launch-failed:";

/** 开窗失败提示的停留时长（ms）：权限提示要读完再决定点不点，比一般告知类提醒略长。 */
export const PLUGIN_ENTRY_NOTICE_MS = 8000;

/** 开窗失败提示的文案 key（`workspace` 命名空间）。 */
export const PLUGIN_ENTRY_NOTICE_I18N_KEY = {
  TITLE: "pluginWindow.launchFailedTitle",
  PERMISSION_DENIED: "pluginWindow.launchPermissionDenied",
  RETRY_LATER: "pluginWindow.launchRetryLater",
} as const;
