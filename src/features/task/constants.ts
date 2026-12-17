/**
 * 任务中心场景域常量（枚举 / 尺寸 / 文案键单点，F5）。
 *
 * 用户可见文案一律走 `tasks` i18n namespace（13 语，`check:i18n-keys`
 * 以 zh-CN 为基准），本文件只存**键名映射**与枚举值，不存字面文案。
 */
import type { TaskRunStatus, UnattendedProfile } from "./types";

/** definition / run 记录的 schema 版本，须与 Rust `TASK_SCHEMA_VERSION` 一致。 */
export const TASK_SCHEMA_VERSION = 1;

/** script 节点默认超时（秒）；上限 clamp 在 Rust 侧（3600s 同源常量）。 */
export const SCRIPT_DEFAULT_TIMEOUT_SECS = 300;

/** agent 节点默认超时（秒，设计 §9.2 超时行）。 */
export const AGENT_DEFAULT_TIMEOUT_SECS = 900;

/** 媒体生成节点的目标超时；网关接入前仅参与持久化契约。 */
export const IMAGE_GEN_DEFAULT_TIMEOUT_SECS = 600;
export const VIDEO_GEN_DEFAULT_TIMEOUT_SECS = 1_800;

/** 当前可配置但不可执行的节点类型。 */
export const TASK_BLOCKED_NODE_TYPES = ["image_gen", "video_gen"] as const;
export const MEDIA_BACKEND_NOT_CONFIGURED = "MEDIA_BACKEND_NOT_CONFIGURED";

export function isTaskNodeExecutionBlocked(nodeType: string): boolean {
  return (TASK_BLOCKED_NODE_TYPES as readonly string[]).includes(nodeType);
}

export function taskGraphHasBlockedNodes(
  nodes: readonly { type: string; config?: unknown }[],
): boolean {
  return nodes.some((node) => {
    if (isTaskNodeExecutionBlocked(node.type)) return true;
    if (node.type !== "iteration" && node.type !== "loop") return false;
    if (node.config === null || typeof node.config !== "object") return false;
    const subgraph = (node.config as { subgraph?: unknown }).subgraph;
    if (subgraph === null || typeof subgraph !== "object") return false;
    const nestedNodes = (subgraph as { nodes?: unknown }).nodes;
    return Array.isArray(nestedNodes) && taskGraphHasBlockedNodes(nestedNodes);
  });
}

/** script 节点运行时；与 Rust `ScriptRuntime` 对齐。 */
export const SCRIPT_RUNTIMES = ["python", "node"] as const;

/** agent 节点隐藏 thread 的 id 前缀（设计 §9.1：`task-{run_id}-{node_id}`）。 */
export const AGENT_TASK_THREAD_PREFIX = "task-";

/** Task Builder 隐藏 thread / stream 与 RPC 守门常量。 */
export const TASK_BUILDER_THREAD_PREFIX = "taskbuilder-";
export const TASK_BUILDER_STREAM_SUFFIX = "-stream";
export const TASK_BUILDER_REQUEST_TIMEOUT_SECS = 1_800;
export const TASK_BUILDER_MAX_TEST_RUNS = 5;
export const TASK_BUILDER_RESULT_MAX_CHARS = 12_000;
export const TASK_BUILDER_PANEL = {
  defaultWidth: 420,
  defaultHeight: 560,
  minWidth: 380,
  maxWidth: 760,
  minHeight: 360,
} as const;
/**
 * AI 搭建面板浮动模式（视口坐标，`FloatingWindowShell`）。
 * - `titlebarInset`：顶部让出标题栏，与 `TITLEBAR_HEIGHT_CLASS`（h-9）同值；
 * - `edgeMargin`：首次浮出时离视口右边、标题栏下沿的距离（默认放右上，不压左侧栏）。
 */
export const TASK_BUILDER_FLOATING = {
  titlebarInset: 36,
  edgeMargin: 16,
} as const;

/**
 * 浮动面板避让内嵌浏览器（原生子 WebView 永远画在页面之上，面板压上去会被盖住）。
 * - `browserSurfaceSelector`：`BrowserTabBody` 根节点的标记，其矩形即子 WebView 所在区域；
 * - `canvasAreaAttr`：画布可见区容器，首次摆放按它的四角依次找位置；
 * - `browserGap`：吸附到浏览器旁边时留的间距；
 * - `pollMs`：浏览器区域变化（面板开关、分隔条拖动、窗口缩放）的探测周期，连续两次读数
 *   一致才算稳定，避免分隔条拖动过程中逐帧吸附；
 * - `snapMs` / `snapEasing`：松手或重算后吸附过去的动画（UIUX 定 160ms）。
 */
export const TASK_BUILDER_BROWSER_AVOID = {
  browserSurfaceSelector: "[data-browser-native-surface]",
  canvasAreaAttr: "data-task-graph-canvas-area",
  browserGap: 8,
  pollMs: 250,
  snapMs: 160,
  snapEasing: "cubic-bezier(0.22, 1, 0.36, 1)",
} as const;

/** 与 sidecar `task_builder/constants.py` 对齐的图 RPC operation。 */
export const TASK_GRAPH_OPERATION = {
  SNAPSHOT: "graph_snapshot",
  ADD_NODE: "graph_add_node",
  REMOVE_NODE: "graph_remove_node",
  UPDATE_NODE_CONFIG: "graph_update_node_config",
  CONNECT: "graph_connect",
  DISCONNECT: "graph_disconnect",
  SET_TASK_META: "graph_set_task_meta",
  RUN_TASK: "graph_run_task",
  RUN_RESULT: "graph_run_result",
  /** 以下三项仅对话页任务档（一个会话管理多个任务）。 */
  TASK_LIST: "task_list",
  TASK_NEW: "task_new",
  TASK_OPEN: "task_open",
} as const;

/** 无人值守权限档取值（与 sidecar `unattended_policy.py` 单一来源对齐）。 */
export const UNATTENDED_PROFILES: readonly UnattendedProfile[] = [
  "read-only",
  "workspace-write",
  "full",
];

/** 权限档 → `tasks` namespace 文案键。 */
export const UNATTENDED_PROFILE_LABEL_KEYS: Record<UnattendedProfile, string> = {
  "read-only": "form.profileReadOnly",
  "workspace-write": "form.profileWorkspaceWrite",
  full: "form.profileFull",
};

/** 运行状态 → 文案键 / 颜色 class（文案经 `tasks` namespace 取值）。 */
export const RUN_STATUS_META: Record<TaskRunStatus, { labelKey: string; className: string }> = {
  queued: { labelKey: "status.queued", className: "text-fg-subtle" },
  running: { labelKey: "status.running", className: "text-info" },
  succeeded: { labelKey: "status.succeeded", className: "text-success" },
  failed: { labelKey: "status.failed", className: "text-danger" },
  timeout: { labelKey: "status.timeout", className: "text-danger" },
  cancelled: { labelKey: "status.cancelled", className: "text-fg-subtle" },
  skipped: { labelKey: "status.skipped", className: "text-fg-subtle" },
};

/** 任务列表卡片外框（加载骨架复用同一份，尺寸才对得上）。 */
export const TASK_CARD_FRAME_CLASS =
  "flex min-h-[140px] flex-col justify-between rounded-2xl bg-surface-elevated p-4 shadow-sm";
/** 任务列表网格布局；列表本身再加 `sd-card-stagger` 让卡片逐张淡入。 */
export const TASK_GRID_LAYOUT = "grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-4";
export const TASK_SKELETON_COUNT = 6;

/** 任务中心子页：工作流任务 / 对话定时（定时项列表 + 运行记录收件箱）。 */
export const TASK_CENTER_TAB = {
  TASKS: "tasks",
  SCHEDULES: "schedules",
} as const;
export type TaskCenterTab = (typeof TASK_CENTER_TAB)[keyof typeof TASK_CENTER_TAB];

/** 任务节点类型 → `tasks` namespace 文案键（画布 / 运行记录展示名）。 */
export const TASK_NODE_LABEL_KEYS: Record<string, string> = {
  start: "node.start",
  end: "node.end",
  text_input: "node.text_input",
  llm: "node.llm",
  condition: "node.condition",
  human_review: "node.human_review",
  script: "node.script",
  agent: "node.agent",
  notify: "node.notify",
  remote: "node.remote",
  delay: "node.delay",
  code: "node.code",
  template: "node.template",
  variable_aggregator: "node.variable_aggregator",
  http_request: "node.http_request",
  iteration: "node.iteration",
  loop: "node.loop",
  image_gen: "node.image_gen",
  video_gen: "node.video_gen",
};
