/**
 * 任务模板库常量。
 *
 * `MONTHLY_*` 与 Rust `src-tauri/src/task_sched/monthly.rs` 同值（双端各有锁值测试）：
 * 每月规则写在 daily schedule 的 expr 里，形如 `monthly:<day>@<lead_days>@<HH:MM>`，
 * 这样旧版只会让这一条任务不触发，而不会让整份任务索引解析失败。
 */

/** 每月规则在 daily expr 里的前缀。 */
export const MONTHLY_EXPR_PREFIX = "monthly:";
/** 每月规则各段分隔符。 */
export const MONTHLY_FIELD_SEPARATOR = "@";
/** 目标日上限；超过当月天数时钳到月末。 */
export const MONTHLY_MAX_DAY = 31;
/** 提前天数上限（不超过最短月份天数）。 */
export const MONTHLY_MAX_LEAD_DAYS = 28;
/** 向后搜索的目标月数上限，与 Rust `MONTHLY_SEARCH_MONTHS` 一致。 */
export const MONTHLY_SEARCH_MONTHS = 14;
/** daily 推导向后看的天数，与 Rust `next_daily_in` 的循环上限一致。 */
export const DAILY_SEARCH_DAYS = 3;
/** interval 最小分钟数，与 Rust `MIN_INTERVAL_MINUTES` 一致。 */
export const MIN_INTERVAL_MINUTES = 1;

/** 启用前确认页展示的「接下来 N 次触发时间」。 */
export const PREVIEW_TRIGGER_COUNT = 5;

/** 模板 token 标记：首批模板全部不消耗 token。 */
export const TEMPLATE_TOKEN_COST = { NONE: "none" } as const;

/** 不消耗 token 的模板不得包含的节点类型。 */
export const TOKEN_CONSUMING_NODE_TYPES: readonly string[] = ["llm", "agent"];

/**
 * 参数占位符：`$[id]` 替换为参数值；`$json[id]` 替换为 JSON 字符串字面量（写进代码节点，
 * 杜绝拼接注入）；`$text[id]` 替换为枚举选项的展示文本。
 */
export const PARAM_PLACEHOLDER_RE = /\$(json|text)?\[([A-Za-z][A-Za-z0-9_]*)\]/g;
export const PLACEHOLDER_FORM = { JSON: "json", TEXT: "text" } as const;

/** 用户输入里不允许出现的变量引用起始符（会被 runner 当成 `{{node.port}}` 解析）。 */
export const VAR_REF_OPEN = "{{";

/** 通知节点正文与标题在远端渠道里合并时的分隔符。 */
export const REMOTE_TEXT_SEPARATOR = "\n";

/** 通知目标：本机通知 / 远端渠道。 */
export const NOTIFY_TARGET_KIND = { LOCAL: "local", REMOTE: "remote" } as const;

/** URL 参数允许的协议（与 Rust `flow_http_request` 一致）。 */
export const TEMPLATE_URL_PROTOCOLS: readonly string[] = ["http:", "https:"];

/** 远端渠道账号下拉值的分隔符（provider 与 account_id 之间）。 */
export const REMOTE_ACCOUNT_KEY_SEPARATOR = "\n";

/** 权限码 → 文案键（权限码取自 `protocol/node-v1/registry.json`）。 */
export const TEMPLATE_PERMISSION_LABEL_KEYS: Readonly<Record<string, string>> = {
  "net.request": "template.permission.netRequest",
  "notification.send": "template.permission.notificationSend",
  "channel.send": "template.permission.channelSend",
  "process.execute": "template.permission.processExecute",
};
