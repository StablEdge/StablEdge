/**
 * 对话里插件暂停卡片「继续」（Q312 乙）的前端常量。值与宿主一致：
 * - `SYSTEM_ORIGIN_PLUGIN_RESUME` ↔ Rust `SystemOrigin::PluginResume` / sidecar `FOOT_PLUGIN_RESUME`；
 * - 字段名 ↔ `src-tauri/src/plugin_worker/control/mod.rs`（`control` 里只有 state / step / action / card_id）；
 * - `PLUGIN_CONTROL_ACTION_PATTERN` ↔ Rust `ACTION_PATTERN`。
 */
import type { SystemOrigin } from "../../generated/commands";

export const SYSTEM_ORIGIN_PLUGIN_RESUME: SystemOrigin = "plugin_resume";

/** 只有这个工具的结果里可能带宿主改写过的暂停 `control`。 */
export const TOOL_NAME_PLUGIN_WORKER = "plugin_worker";

/** `plugin_worker` 工具输出（`WorkerInvokeResult`）里装插件 output 的字段。 */
export const RESULT_JSON_FIELD = "result_json";
export const CONTROL_FIELD = "control";
export const STATE_PAUSED = "paused";

/** 宿主 `plugin_control_status` 返回的状态。 */
export const PLUGIN_CARD_STATE = {
  ACTIVE: "active",
  EXPIRED: "expired",
} as const;

/** card_id 由宿主生成（UUID）；超长或非字符串一律不画卡片。 */
export const PLUGIN_CARD_ID_MAX_CHARS = 64;
/** 动作名必须是已注册的 pc 方法名形状；不匹配时不显示动作名。 */
export const PLUGIN_CONTROL_ACTION_PATTERN = /^pc\.[a-z_]+$/;
export const PLUGIN_CONTROL_ACTION_MAX_CHARS = 64;

/** 卡片在界面上的状态；`data-state` 取这些值。 */
export const PLUGIN_RESUME_VIEW = {
  CHECKING: "checking",
  ACTIVE: "active",
  RESUMING: "resuming",
  RESUMED: "resumed",
  BUSY: "busy",
  EXPIRED: "expired",
} as const;
export type PluginResumeView = (typeof PLUGIN_RESUME_VIEW)[keyof typeof PLUGIN_RESUME_VIEW];

/** 宿主错误码（`plugin_worker/codes.rs`）。 */
export const PLUGIN_CONTROL_THREAD_BUSY = "PLUGIN_CONTROL_THREAD_BUSY";
