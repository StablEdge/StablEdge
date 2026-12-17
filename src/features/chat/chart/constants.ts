/**
 * 对话内图表（StablEdge Chart DSL）的上限、错误码与围栏名。
 *
 * 上限值与 sidecar 提示词片段 `python/app/agent/prompts/chart_rules.py` 必须一致，
 * `test_chart_rules.py` 会读本文件逐项核对。
 */

/** 代码块语言名：```stabledge-chart。 */
export const CHART_FENCE_LANGUAGE = "stabledge-chart";
/** 当前唯一支持的 DSL 版本（spec.v）。 */
export const CHART_SPEC_VERSION = 1;

/** 单张图最多多少行数据。 */
export const CHART_MAX_ROWS = 500;
/** 最多多少列。 */
export const CHART_MAX_COLUMNS = 16;
/** 最多多少条系列（y 列数，或按 series 列分组后的组数）。 */
export const CHART_MAX_SERIES = 12;
/** 数据点总数上限（行数 × 系列数）；超了提示改用表格或文件。 */
export const CHART_MAX_POINTS = 2000;
/** 标题最长字符数。 */
export const CHART_TITLE_MAX_CHARS = 120;
/** 列名、单位、单元格字符串的最长字符数。 */
export const CHART_TEXT_MAX_CHARS = 80;
/** 代码块原文上限：超了不解析，直接按超限处理。 */
export const CHART_SOURCE_MAX_CHARS = 200_000;

/** 闭合后解析结果的缓存条数：长对话来回滚动时不重复解析。 */
export const CHART_PARSE_CACHE_LIMIT = 64;
/** 校验失败退回表格时最多显示多少行。 */
export const CHART_FALLBACK_TABLE_MAX_ROWS = 200;

/** 图表类型。堆叠图 = bar / line + `stack: true`。 */
export const CHART_TYPES = ["bar", "line", "pie", "scatter", "heatmap"] as const;

/** 列类型：time 按类别轴处理（原样显示，不做时区换算）。 */
export const CHART_COLUMN_TYPES = ["number", "string", "time"] as const;
/** 列对象允许的键。 */
export const CHART_COLUMN_KEYS = ["key", "label", "type", "unit"] as const;

/** DSL 顶层允许的键（正向白名单，其它一律拒绝）。 */
export const CHART_SPEC_KEYS = [
  "v",
  "type",
  "title",
  "unit",
  "columns",
  "rows",
  "x",
  "y",
  "series",
  "value",
  "stack",
] as const;

/** 校验失败的错误码：前端内部常量，不跨进程、不登记 docs/error-codes.md。 */
export const CHART_ERROR = {
  INVALID_JSON: "chart_invalid_json",
  NOT_OBJECT: "chart_not_object",
  UNKNOWN_KEY: "chart_unknown_key",
  VERSION: "chart_version",
  INVALID_FIELD: "chart_invalid_field",
  UNSAFE_CONTENT: "chart_unsafe_content",
  REMOTE_URL: "chart_remote_url",
  FUNCTION_VALUE: "chart_function_value",
  TOO_LARGE: "chart_too_large",
} as const;

export type ChartErrorCode = (typeof CHART_ERROR)[keyof typeof CHART_ERROR];

/** 安全类错误：不退回表格，只原样显示代码块。 */
export const CHART_SECURITY_ERRORS: ReadonlySet<ChartErrorCode> = new Set([
  CHART_ERROR.UNSAFE_CONTENT,
  CHART_ERROR.REMOTE_URL,
  CHART_ERROR.FUNCTION_VALUE,
]);

/** 错误码 → 提示文案的 i18n key（chat 命名空间）。 */
export const CHART_ERROR_I18N: Record<ChartErrorCode, string> = {
  chart_invalid_json: "chart.error.invalidJson",
  chart_not_object: "chart.error.notObject",
  chart_unknown_key: "chart.error.unknownKey",
  chart_version: "chart.error.version",
  chart_invalid_field: "chart.error.invalidField",
  chart_unsafe_content: "chart.error.unsafeContent",
  chart_remote_url: "chart.error.remoteUrl",
  chart_function_value: "chart.error.functionValue",
  chart_too_large: "chart.error.tooLarge",
};

/** HTML 标签、脚本协议、ECharts 图片符号：出现在任何字符串里都拒绝。 */
export const CHART_UNSAFE_TEXT_RE =
  /<\s*[a-z!/?]|\b(?:javascript|vbscript|data)\s*:|image:\/\/|\bon[a-z]+\s*=/i;
/** 远程地址：spec 只收内联数据，不许引用任何 URL。 */
export const CHART_REMOTE_URL_RE = /\b(?:https?|ftp|wss?|file):\/\/|^\s*\/\//i;
/** 函数源码：`function (`、箭头函数。 */
export const CHART_FUNCTION_TEXT_RE = /\bfunction\s*[\w$]*\s*\(|=>/;

/** CSV 公式注入：字符串单元格以这些字符开头时前面补 `'`。 */
export const CSV_FORMULA_PREFIX_RE = /^[=+\-@]/;
export const CSV_FORMULA_GUARD = "'";
/**
 * 各接收端是否会渲染图表块。手机端（iOS 客户端）与远端投送（IM 文本）目前都不会，
 * 一律降级为 Markdown 表格；某端接入渲染后在握手里带能力位，再把这里改成按能力位判断。
 */
export const CHART_SURFACE_RENDERS = { mobile: false, remote: false } as const;
export type ChartSurface = keyof typeof CHART_SURFACE_RENDERS;

/** 编译出的 option 里的版式数值。 */
export const CHART_LAYOUT = {
  titleFontSize: 13,
  axisFontSize: 11,
  gridSide: 12,
  gridTop: 36,
  gridTopNoTitle: 16,
  gridBottom: 32,
  pieRadius: "62%",
  visualMapItemHeight: 120,
} as const;
/** 堆叠组名：同一张图只有一组堆叠。 */
export const CHART_STACK_GROUP = "total";
/** 画布高度与 PNG 导出倍率。 */
export const CHART_HEIGHT_PX = 280;
export const CHART_PNG_PIXEL_RATIO = 2;
/** 导出文件名前缀。 */
export const CHART_FILE_PREFIX = "chart";
export const CHART_PNG_EXTENSION = "png";
