/**
 * 任务关联链接的预校验阈值，与 UB 派任务契约对齐（docs/messaging/api.md「task.links[]」、
 * events-errors.md 5626 / 5621）：
 * - url 必填、去掉首尾空白后不能为空、只能是带 host 的 https → 违反时 UB 回 422 / 5626；
 * - 单条 url 超过 2048 字符或链接超过 20 条 → UB 回 413 / 5621；
 * - summary 可以为空，最长 300 字符。
 * 供 D6 对接 UB 时在桌面侧先拦一遍。
 */

/** 链接条数上限（UB 5621）。 */
export const TASK_LINKS_MAX = 20;
/** 单条 url 最长字符数（UB 5621）。 */
export const TASK_LINK_URL_MAX_CHARS = 2048;
/** 摘要最长字符数。 */
export const TASK_LINK_SUMMARY_MAX_CHARS = 300;
/** 唯一允许的协议（UB 5626）。 */
export const TASK_LINK_PROTOCOL = "https:";
/** 原文里 host 所在段：`https://` 之后、第一个 `/ ? #` 之前不能为空。 */
export const TASK_LINK_AUTHORITY_PREFIX = "https://";
export const TASK_LINK_AUTHORITY_END = /[/?#]/;

/** 每条链接的校验结果码。 */
export const TASK_LINK_ERROR = {
  urlRequired: "url_required",
  urlNotHttps: "url_not_https",
  urlNoHost: "url_no_host",
  urlTooLong: "url_too_long",
  summaryTooLong: "summary_too_long",
  tooMany: "too_many",
} as const;
export type TaskLinkError = (typeof TASK_LINK_ERROR)[keyof typeof TASK_LINK_ERROR];

/** 正文里链接行的写法（UB shares.md 渲染模板）：`- {摘要}：{url}`，摘要为空时 `- {url}`。 */
export const TASK_LINK_LINE_PREFIX = "- ";
export const TASK_LINK_SUMMARY_SEPARATOR = "：";
