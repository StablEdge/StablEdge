export const MAX_PLUGIN_BRIDGE_MESSAGE_BYTES = 1024 * 1024;
/** `host.service.invoke`（含 net.fetch 的 base64 体）允许更大的桥帧，以覆盖 10MB+ 图片上传。 */
export const MAX_PLUGIN_HOST_SERVICE_MESSAGE_BYTES = 48 * 1024 * 1024;
export const DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS = 30_000;
export const MAX_PLUGIN_WORKER_TIMEOUT_MS = 120_000;
/**
 * `agent.lite.send`、`agent.trigger` 的 bridge 时限（契约第 10 节第 18、23 条）：引擎等宿主受理最多
 * 90 秒（`PLUGIN_AGENT_LITE_ACCEPT_TIMEOUT_MS`），前面还有定对话、等模型目录、转存截图，留 10 秒余量。
 * 宿主窗口中继的时限（95 秒）必须小于它。与 `sdk_request_script.rs` 的同名常量一致。
 */
export const AGENT_SEND_BRIDGE_TIMEOUT_MS = 100_000;
/** 与宿主 `request()` 的 clamp 下限一致。 */
export const MIN_PLUGIN_WORKER_TIMEOUT_MS = 100;
/** 单个 surface 每个限流窗口内最多接收的 bridge 请求数。 */
export const MAX_PLUGIN_BRIDGE_REQUESTS_PER_WINDOW = 60;
export const PLUGIN_BRIDGE_RATE_WINDOW_MS = 1_000;
/** request_id 去重表的容量；超出后淘汰最早的。 */
export const MAX_PLUGIN_BRIDGE_SEEN_REQUEST_IDS = 1_000;
/** `ui.set_title` 的标题上限。 */
export const MAX_PLUGIN_SURFACE_TITLE_CHARS = 80;
