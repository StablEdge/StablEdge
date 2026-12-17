/** 「搜索文件」紧凑行与「勘阅」组标题用到的常量。 */

/** 搜索行 detail 各段（搜索词、范围、glob、仅文件名）之间、勘阅组标题各段之间的分隔符。 */
export const SEARCH_DETAIL_SEPARATOR = " · ";
/** 范围超出工作区时只显示最后几级路径（如 `tools/definitions.ts`）。 */
export const SEARCH_SCOPE_TAIL_SEGMENTS = 2;
/** 显示用路径统一的分隔符。 */
export const DISPLAY_PATH_SEPARATOR = "/";
/** 归一后等同工作区根的写法：不限范围，不显示范围。 */
export const WORKSPACE_ROOT_ALIASES: ReadonlySet<string> = new Set(["", "."]);

export const SEARCH_INPUT_FIELD_QUERY = "query";
export const SEARCH_INPUT_FIELD_GLOB = "glob";
export const SEARCH_INPUT_FIELD_MODE = "mode";
/** `mode=files`：只按文件名 / 路径搜索。 */
export const SEARCH_MODE_FILES = "files";

/**
 * 宿主 search 路由（security/server/routes/search/output.rs）输出里的截断标记行前缀。
 * 与下方 SEARCH_OUTPUT_NO_MATCHES 一样由 searchOutputParity.test.ts 锁定：必须原样出现在 Rust 源码里。
 */
export const SEARCH_OUTPUT_TRUNCATED_MARKERS: readonly string[] = [
  "... truncated more matches",
  "... [output truncated]",
];
/**
 * 宿主 search 路由（routes/search.rs 的 NO_MATCHES）的无结果输出首行（其后可能跟 `[` 开头的提示行）；
 * 由 searchOutputParity.test.ts 锁定。
 */
export const SEARCH_OUTPUT_NO_MATCHES = "No matches found.";
/** rg 上下文分组分隔行。 */
export const SEARCH_OUTPUT_GROUP_SEPARATOR = "--";
/** 宿主附加的说明行（如部分结果提示）以它开头，不算命中。 */
export const SEARCH_OUTPUT_NOTICE_PREFIX = "[";
/** content 模式命中行：`<路径>:<行号>:<正文>`；路径可含盘符冒号，懒匹配取第一个 `:数字:`。 */
export const SEARCH_HIT_LINE_PATTERN = /^(.+?):(\d+):/;
/** 结果被截断时计数只是下限，数字后加这个后缀。 */
export const SEARCH_COUNT_TRUNCATED_SUFFIX = "+";
/** 末级名带扩展名才当作单个文件（入参里看不出是文件还是目录时的启发式）。 */
export const FILE_EXTENSION_PATTERN = /\.[A-Za-z0-9_-]+$/;

/**
 * 紧凑行布局：图标、标签、徽标、状态不收缩不换行；只有 detail 收缩并省略号截断。
 * 否则 detail 是一整条不可断的长路径时，flex 会把中文标签压成每行一个字的竖排。
 */
export const COMPACT_ROW_ICON_CLASS = "inline-flex h-4 w-4 shrink-0 items-center justify-center";
export const COMPACT_ROW_LABEL_CLASS = "shrink-0 whitespace-nowrap font-mono leading-none";
export const COMPACT_ROW_FIXED_CLASS = "inline-flex shrink-0 items-center whitespace-nowrap";
export const COMPACT_ROW_DETAIL_CLASS = "min-w-0 truncate font-mono leading-none text-fg-muted";
export const COMPACT_ROW_META_CLASS =
  "shrink-0 whitespace-nowrap leading-none tabular-nums text-fg-subtle";
/** 折叠组标题（如「勘阅 · 读取 3 个文件 · 搜索 2 次」）：窄窗口下截断而不是折行。 */
export const COLLAPSIBLE_TOOL_TITLE_CLASS = "min-w-0 truncate whitespace-nowrap";
export const COMPACT_ROW_WRAPPER_CLASS = "flex w-fit min-w-0 max-w-full items-center gap-1";

export const OFFICE_READ_ACTIONS: ReadonlySet<string> = new Set(["read_content", "inspect_layout"]);
export const TEXT_FILE_ACTION_READ = "read";
export const TEXT_FILE_ACTION_SEARCH = "search";
export const CONVERSATION_ACTION_SEARCH = "search";
export const CONVERSATION_ACTION_GET = "get";
