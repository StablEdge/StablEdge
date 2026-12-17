/**
 * 0.4.6 插件包裹：从独立插件窗口拖到主窗口（拖拽契约 §5）的前端常量。
 * 宿主一侧的同名规则在 `src-tauri/src/plugin/window/chip_drag/mod.rs`，值须一致。
 */
import { PLUGIN_WORKSPACE_METHOD } from "../../../generated/pluginWorkspaceProtocol";
import { PLUGIN_CHIP_DRAG_MAX_MS } from "../../chat/plugin-chip-drag/constants";

/** 桥方法名，取自 workspace-bridge registry 的生成产物。 */
export const PLUGIN_CHIP_DRAG_METHOD = PLUGIN_WORKSPACE_METHOD.CHAT_CHIP_DRAG;

/** `chat.chip_drag` 的 phase（契约 §3）。窗口里 start / end 走中继，move / cancel 留在壳页。 */
export const CHIP_DRAG_PHASE = {
  START: "start",
  MOVE: "move",
  END: "end",
  CANCEL: "cancel",
} as const;

/** 桥参数字段名（插件 → 壳页 → 中继）。`host_point` 只由宿主写。 */
export const CHIP_DRAG_PARAM = {
  PHASE: "phase",
  DRAG_ID: "drag_id",
  CHIP: "chip",
  LABEL: "label",
  REF: "ref",
  TEXT: "text",
  FILES: "files",
  REASON: "reason",
  HOST_POINT: "host_point",
} as const;

/**
 * 错误码。`PLUGIN_CHAT_CHIP_NOT_DECLARED` 由协议会话登记，对齐后改为生成产物；
 * `PLUGIN_CHIP_DRAG_*` 由本线登记（`docs/error-codes.md` §59「插件包裹拖拽」，宿主 `plugin/codes.rs`）。
 */
export const CHIP_DRAG_ERROR = {
  CHIP_NOT_DECLARED: "PLUGIN_CHAT_CHIP_NOT_DECLARED",
  /** 只在前端产生：中继超时 / 主窗口没响应，取消、不重试。 */
  RELAY_UNAVAILABLE: "PLUGIN_CHIP_DRAG_RELAY_UNAVAILABLE",
  POINTER_UNAVAILABLE: "PLUGIN_CHIP_DRAG_POINTER_UNAVAILABLE",
  SESSION_EXPIRED: "PLUGIN_CHIP_DRAG_SESSION_EXPIRED",
} as const;

/** 宿主中继不可用时回的码（`relay_unavailable`，与 `PLUGIN_AGENT_LITE_UNAVAILABLE` 同值）。 */
export const RELAY_UNAVAILABLE_HOST_CODE = "PLUGIN_AGENT_LITE_UNAVAILABLE";

/** 壳页取消 / 报松手时报给宿主的原因（短代码，宿主只用于日志与主窗口统计）。 */
export const CHIP_DRAG_REASON = {
  ESCAPE: "escape",
  BLUR: "blur",
  PLUGIN: "plugin",
  RELAY_UNAVAILABLE: "relay_unavailable",
  POINTER_UNAVAILABLE: "pointer_unavailable",
  /** 轮询发现主键松开（`release` 信号；宿主只按自己读到的主键与光标处理）。 */
  RELEASED: "released",
  UNMOUNT: "unmount",
  /** 壳页兜底：到时仍没结果（信号或中继卡住）就收尾。 */
  TIMEOUT: "timeout",
} as const;

/** 轮询间隔（ms，约一帧）；任何时刻至多一个在途轮询。 */
export const CHIP_DRAG_POLL_INTERVAL_MS = 16;

/**
 * start 回包兜底的余量（ms）：盖住最后一刻松手时宿主代发落点的中继时限
 * （Rust `CHIP_DRAG_RELAY_TIMEOUT`，3 秒）和看门狗余量，免得把还在路上的插入判成没放进去。
 */
export const CHIP_DRAG_OUTCOME_SLACK_MS = 4_000;

/**
 * 插件 `startChipDrag` 的 start 回包最多等这么久：总时长上限加余量，到点一定回 `{ inserted: false }`。
 * 须短于宿主 bridge 默认时限（30 秒）。
 */
export const CHIP_DRAG_OUTCOME_FALLBACK_MS = PLUGIN_CHIP_DRAG_MAX_MS + CHIP_DRAG_OUTCOME_SLACK_MS;

/**
 * 窗口失焦事件。焦点从壳页移进插件 iframe 时外层也会收到 blur，所以收到后再看
 * `document.hasFocus()`：仍为真（焦点在本窗口的 iframe 里）就不算失焦。
 */
export const WINDOW_BLUR_EVENT = "blur";

/** 主窗口会话键前缀：窗口来源与主窗口内拖拽的 drag_id 互不相撞。 */
export const WINDOW_DRAG_KEY_PREFIX = "window:";

/** 预览相对光标的偏移（px），不挡住光标下的落点。 */
export const CHIP_DRAG_PREVIEW_OFFSET_PX = 12;

/** 文案 key（`workspace` 命名空间）。 */
export const CHIP_DRAG_I18N_KEY = {
  /** 预览下方的一行提示：拖到主窗口的输入框里松开。 */
  HINT: "pluginWindow.chipDrag.hint",
} as const;

export const CHIP_DRAG_LOG_TAG = "[plugin-chip-drag-window]";
