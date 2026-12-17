import { TOOL_SEARCH_TOOL_NAME } from "../../entities/chat/deferredTool";
import { CHAT_BLOCK_CLASS } from "../../features/chat/surface/chatSurfaceStyles";

/** Todo 卡片收起态当前执行条的最大显示长度，超出后以省略号收束。 */
export const TODO_ACTIVE_FORM_COLLAPSED_MAX_LENGTH = 42;

/**
 * agent 流式期间 file_* 写盘工具结果驱动的工作区刷新节流间隔（毫秒）。
 *
 * 用节流而非防抖：agent 连续写盘时 tool_result 持续到达，防抖会让刷新
 * 永远推迟到流结束；节流保证最迟每个窗口刷新一次，文件树 / 编辑器接近实时。
 */
export const FILE_REFRESH_THROTTLE_MS = 500;

/**
 * 文件工具卡打开外部编辑器时，为找首个改动行最多读文件开头多少字节。改动不在这段里
 * 就从第 1 行打开；不为一个行号整读大文件。
 */
export const FILE_CARD_LINE_LOOKUP_MAX_BYTES = 1024 * 1024;

/** `@` 同事候选接口（UB，要求企业上下文；apiClient baseURL 已含 `/api/v1`）。 */
export const COLLEAGUES_PATH = "/colleagues";
/** `@` 同事候选单次最多返回条数；超出时 UB 回 `truncated: true`。 */
export const COLLEAGUES_LIMIT = 20;

/** 输入框附件 chip 中目录项使用的强调色：品牌蓝（黄色只留给提醒）。 */
export const CHAT_FOLDER_CHIP_COLOR = "var(--wna-primary)";

/** Ant Design `FolderOpenOutlined` 的 SVG HTML，用于 contentEditable 动态 chip。 */
export const FOLDER_OPEN_OUTLINED_SVG_HTML =
  '<svg viewBox="64 64 896 896" focusable="false" data-icon="folder-open" width="1em" height="1em" fill="currentColor" aria-hidden="true"><path d="M928 444H820V330.4c0-17.7-14.3-32-32-32H473L392.2 194c-6.1-7.8-15.4-12.3-25.3-12.3H156c-17.7 0-32 14.3-32 32v596.6c0 17.7 14.3 32 32 32h632c13.4 0 25.4-8.4 30-21l140-340c1.3-3.8 2-7.9 2-12.1 0-17.7-14.3-32-32-32zM188 245.7h161.2l80.8 104.4c6.1 7.8 15.4 12.3 25.3 12.3H756V444H238c-13.4 0-25.4 8.4-30 21l-20 48.6V245.7zm575.3 532.6H238.7l104-270h524.6l-104 270z"></path></svg>';

export const TOOL_NAME_READ = "read";
export const TOOL_NAME_GREP = "grep";
export const TOOL_NAME_OFFICE_READ = "office_read";
export const TOOL_NAME_MEMORY_READ = "memory_read";
export const TOOL_NAME_MEMORY_APPEND = "memory_append";
export const TOOL_NAME_TEXT_FILE = "text_file";
export const TOOL_NAME_MEMORY = "memory";
export const TOOL_NAME_OFFICE = "office";
export const TOOL_NAME_BROWSER = "browser";
export const TOOL_NAME_TERMINAL = "terminal";
export const TOOL_NAME_CONVERSATION = "conversation";
export const TOOL_NAME_TODO_WRITE = "todo_write";
export const TOOL_NAME_FETCH_PAGE = "fetch_page";
export const TOOL_NAME_WEB_SEARCH = "web_search";

/**
 * 归入「探索」折叠块的只读 / 浏览类工具集合。
 *
 * 这些工具属于"调查取证"性质（读文件、检索、浏览网页），会与相邻的「思考」
 * 合并进同一个可折叠的「探索」块——否则每次思考各自成块（多段"思考 >"），
 * 尤其是浏览网页这类连续 thinking + browser_* 的场景。写盘 / 编辑 / 终端等
 * 会改变状态的动作工具不在此列，仍各自渲染成独立卡片。
 */
export const EXPLORATION_TOOL_NAMES: ReadonlySet<string> = new Set([
  TOOL_NAME_READ,
  TOOL_NAME_GREP,
  TOOL_NAME_OFFICE_READ,
  TOOL_NAME_MEMORY_READ,
  TOOL_NAME_FETCH_PAGE,
  TOOL_NAME_WEB_SEARCH,
  "browser_open",
  "browser_navigate",
  "browser_click",
  "browser_type",
  "browser_screenshot",
  "browser_get_text",
  "browser_execute_js",
  "browser_close",
  TOOL_NAME_BROWSER,
  TOOL_NAME_CONVERSATION,
  TOOL_SEARCH_TOOL_NAME,
]);
export const TOOL_STATUS_FAILED = "failed";
export const TOOL_STATUS_RUNNING = "running";
export const TOOL_STATUS_SUCCESS = "success";
/** 所在轮次已结束却始终没有结果（用户中断、流异常断开）：不再显示「运行中」。 */
export const TOOL_STATUS_INTERRUPTED = "interrupted";
/** 被网关 / 门禁 / 无人值守 / 用户拒绝拦下、工具根本没跑（结果帧 `executed: false`）：沿用失败的样式，文案是「未执行」。 */
export const TOOL_STATUS_NOT_EXECUTED = "not_executed";
export const TOOL_INPUT_FIELD_ACTION_NAME = "action_name";
export const TOOL_INPUT_FIELD_COMMAND = "command";
export const TOOL_INPUT_FIELD_LIMIT = "limit";
export const TOOL_INPUT_FIELD_OFFSET = "offset";
export const TOOL_INPUT_FIELD_PATH = "path";
export const TOOL_INPUT_FIELD_PATTERN = "pattern";
export const TOOL_INPUT_FIELD_SCOPE = "scope";
export const TOOL_INPUT_FIELD_SCRIPT_PATH = "script_path";

export const TOOL_DETAIL_SEPARATOR = " @ ";
export const TOOL_READ_LINE_PREFIX = "L";
export const TOOL_OUTPUT_TRUNCATE_LENGTH = 500;
/** 失败紧凑行悬停提示只放错误摘要（首行），超出截断；完整说明点开看。 */
export const TOOL_FAILURE_TOOLTIP_MAX_CHARS = 120;
export const TOOL_ICON_SIZE_SMALL = 12;

/**
 * 编辑态气泡衍生的浮层（右键菜单、选择器下拉、用量环 Popover、弹窗）都 portal 到 body，
 * 不在气泡 DOM 里；点在这些浮层里、或焦点在里面按 Esc，都不算离开编辑态。
 */
export const BUBBLE_EDIT_OVERLAY_SELECTOR = [
  ".ant-dropdown",
  ".ant-popover",
  ".ant-select-dropdown",
  ".ant-modal-root",
  "[role=menu]",
  "[role=dialog]",
  "[role=listbox]",
].join(",");
/** 点击气泡后确认"有没有回答"期间（全量载入历史）的轻量反馈。 */
export const BUBBLE_HYDRATING_CLASS = "opacity-60 cursor-wait";

/** 流式文字由透明到实色的时长（ms）。 */
export const STREAMING_FADE_MS = 400;

/**
 * 在写块的逐字淡入（每帧新放出的文字由透明到实色，见 `useStreamingReveal`）；
 * 不显示尾部光标。动画只作用于在写块，定稿块不带动画。
 */
export const STREAMING_MARKDOWN_CONFIG = {
  hasNextChunk: true,
  enableAnimation: true,
  animationConfig: { fadeDuration: STREAMING_FADE_MS, easing: "ease-out" },
  tail: false,
} as const;

export const EXPLORATION_CONTENT_CLASS = "space-y-1.5";
/** 雾块：不描边，层次只靠底色（token 见 index.css 的 --chat-*）。 */
export const TOOL_CARD_CLASS = CHAT_BLOCK_CLASS;
/** 需要用户作答 / 授权的卡片与工具卡同为雾块，状态由标题行的 StatusTag 表达。 */
export const INTERACTIVE_CARD_CLASS = CHAT_BLOCK_CLASS;
export const TOOL_CARD_HEADER_CLASS =
  "w-full flex items-center gap-2 px-4 py-2.5 text-caption font-medium text-fg-secondary hover:bg-chat-hover transition-colors";
export const TOOL_CARD_DETAIL_CLASS = "px-4 pb-3 pt-0.5 space-y-1";
export const COMPACT_TOOL_CARD_CLASS =
  "flex w-fit min-w-0 max-w-full select-none items-center gap-1.5 py-0.5 text-caption text-fg-subtle disabled:cursor-default enabled:cursor-pointer enabled:hover:text-fg-secondary";
export const COLLAPSIBLE_TOOL_GROUP_CLASS = "text-caption text-fg-subtle";
/** 进行中状态行（正在编辑 / 正在创建 / 正在编写 / 等待下一步），字号与"正在思考"同为 body 档。 */
export const STATUS_LINE_CLASS = "my-2 flex min-w-0 items-baseline gap-1.5 text-body";
export const STATUS_LINE_VERB_CLASS = "sd-shimmer-text shrink-0";
export const STATUS_LINE_VERB_STATIC_CLASS = "shrink-0 text-fg-muted";
export const STATUS_LINE_VERB_DANGER_CLASS = "shrink-0 text-danger";
export const STATUS_LINE_NAME_CLASS = "min-w-0 truncate text-fg-secondary";
export const STATUS_LINE_DETAIL_CLASS = "shrink-0 text-caption text-fg-subtle tabular-nums";
export const COLLAPSIBLE_TOOL_TRIGGER_CLASS =
  "ant-think-status-wrapper flex w-fit min-w-0 max-w-full items-center gap-1.5 rounded px-0 py-0.5 text-left transition-colors hover:text-fg-secondary";
