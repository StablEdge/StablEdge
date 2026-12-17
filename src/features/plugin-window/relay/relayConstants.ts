/**
 * Q459 窗口中继的常量（`docs/events.md` §2.57，契约第 10 节第 21、23、24 条）。
 * 方法 → 权限的判定在宿主 `relay_policy.rs`；这里只列「哪些方法要走中继」和下发给窗口的授权。
 */
import { PLUGIN_WORKSPACE_METHOD as M } from "../../../generated/pluginWorkspaceProtocol";
import { AGENT_CAPABILITY } from "../../plugin-workspace/agentLite/constants";

/** 窗口里经宿主转主窗口代发的方法（与宿主 `relay_policy::required_capability` 一致）。 */
export const PLUGIN_WINDOW_RELAYED_METHODS: ReadonlySet<string> = new Set<string>([
  M.AGENT_LITE_SEND,
  M.AGENT_LITE_STOP,
  M.AGENT_LITE_THREADS_LIST,
  M.AGENT_LITE_THREADS_GET,
  M.AGENT_LITE_MODELS_LIST,
  M.AGENT_LITE_PROJECTS_LIST,
  M.AGENT_LITE_REVEAL,
  M.AGENT_TRIGGER,
  M.ACCOUNT_BALANCE_GET,
  M.ACCOUNT_USAGE_BY_MODEL,
  M.ACCOUNT_USAGE_GET,
]);

/** 会发起一轮的方法：迟到的成功应答要把这一轮停掉（契约第 23 条）。 */
export const PLUGIN_WINDOW_RUN_STARTING_METHODS: ReadonlySet<string> = new Set<string>([
  M.AGENT_LITE_SEND,
  M.AGENT_TRIGGER,
]);

/**
 * 窗口里仍可下发的 `agent.*` 权限：这两项经中继由宿主按窗口会话复核（契约第 24 条），
 * 其余 `agent.*`（context / events / capture）窗口一律不给。权限名用 bridge 线的 `AGENT_CAPABILITY`。
 */
export const PLUGIN_WINDOW_RELAYED_AGENT_CAPABILITIES: ReadonlySet<string> = new Set<string>([
  AGENT_CAPABILITY.LITE,
  AGENT_CAPABILITY.TRIGGER,
]);

/**
 * 发起一轮的方法 → 结果里这一轮 run id 的字段名：迟到应答按 run id 撤掉那一轮（契约第 23 条），
 * 不按对话停，免得停到同一插件在同一对话上更早的一轮。send 回 `{run_id, thread_id, queued}`（§3.1），
 * trigger 回 `{trigger_id, thread_id, sent}`，`trigger_id` 就是这一轮的 run id。
 */
export const RELAY_RESULT_RUN_ID_KEY: Readonly<Record<string, string>> = {
  [M.AGENT_LITE_SEND]: "run_id",
  [M.AGENT_TRIGGER]: "trigger_id",
};

/** 方法报错时 `details` 只留这三个字段（契约第 10 节第 5 条；宿主也会再清洗一遍）。 */
export const RELAY_ERROR_DETAIL_KEYS: readonly string[] = ["reason", "host_error_code", "field"];

/**
 * 主窗口记住的「发起过中继的窗口实例」上限：只用于判断 `agent.lite.run` 是否该回推给窗口，
 * 超出时淘汰最早的（窗口已关的实例宿主本来也会丢）。
 */
export const RELAY_KNOWN_INSTANCES_LIMIT = 256;

/**
 * 宿主等主窗口应答的时限（镜像 `relay_policy.rs` 的 `SEND_RELAY_TIMEOUT` / `DEFAULT_RELAY_TIMEOUT`），
 * 前端不用它计时，只用于单测锁住契约第 23 条的先后关系：引擎受理上限 < 宿主中继 < 壳页 bridge。
 */
export const PLUGIN_WINDOW_RELAY_HOST_TIMEOUT_MS = {
  RUN_STARTING: 95_000,
  DEFAULT: 25_000,
} as const;

export const PLUGIN_WINDOW_RELAY_LOG_TAG = "[plugin-window-relay]";
