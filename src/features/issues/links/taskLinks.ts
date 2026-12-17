/**
 * 任务关联链接（UB 派任务的 `task.links[]`）的纯函数：逐条预校验与正文行写法。
 * 阈值见 `./constants`（对齐 UB 5626 / 5621），D6 对接 UB 时使用；不碰 store 与 IPC。
 */
import {
  TASK_LINK_AUTHORITY_END,
  TASK_LINK_AUTHORITY_PREFIX,
  TASK_LINK_ERROR,
  TASK_LINK_LINE_PREFIX,
  TASK_LINK_PROTOCOL,
  TASK_LINK_SUMMARY_MAX_CHARS,
  TASK_LINK_SUMMARY_SEPARATOR,
  TASK_LINK_URL_MAX_CHARS,
  TASK_LINKS_MAX,
  type TaskLinkError,
} from "./constants";

export interface TaskLink {
  url: string;
  /** 可以为空。 */
  summary: string;
}

/** 字符数按码点算（与服务端按字符计长一致），emoji 等不算两个。 */
function charCount(text: string): number {
  return Array.from(text).length;
}

function parseUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function urlError(rawUrl: string): TaskLinkError | null {
  const url = rawUrl.trim();
  if (!url) return TASK_LINK_ERROR.urlRequired;
  if (charCount(url) > TASK_LINK_URL_MAX_CHARS) return TASK_LINK_ERROR.urlTooLong;
  const parsed = parseUrl(url);
  if (parsed && parsed.protocol !== TASK_LINK_PROTOCOL) return TASK_LINK_ERROR.urlNotHttps;
  // 浏览器 URL 解析会把 `https:///x`、`https:x` 规整出 host，UB 侧取不到 host 会拒：按原文看「//」后的 authority。
  const lower = url.toLowerCase();
  if (!lower.startsWith(TASK_LINK_AUTHORITY_PREFIX)) return TASK_LINK_ERROR.urlNoHost;
  const authority = url.slice(TASK_LINK_AUTHORITY_PREFIX.length).split(TASK_LINK_AUTHORITY_END)[0];
  if (!authority || !parsed?.hostname) return TASK_LINK_ERROR.urlNoHost;
  return null;
}

/** 单条链接的问题；没有问题返回 null。 */
export function validateTaskLink(link: TaskLink): TaskLinkError | null {
  const error = urlError(link.url);
  if (error) return error;
  if (charCount(link.summary) > TASK_LINK_SUMMARY_MAX_CHARS) return TASK_LINK_ERROR.summaryTooLong;
  return null;
}

/** 逐条校验：返回与入参等长的结果，超出条数上限的那些记 `too_many`。 */
export function validateTaskLinks(links: readonly TaskLink[]): (TaskLinkError | null)[] {
  return links.map((link, index) =>
    index >= TASK_LINKS_MAX ? TASK_LINK_ERROR.tooMany : validateTaskLink(link),
  );
}

/** 整组是否都能发给 UB。 */
export function taskLinksValid(links: readonly TaskLink[]): boolean {
  return validateTaskLinks(links).every((error) => error === null);
}

/** 正文里的一行：`- {摘要}：{url}`；摘要为空（含全空白）时 `- {url}`。 */
export function taskLinkLine(link: TaskLink): string {
  const url = link.url.trim();
  const summary = link.summary.trim();
  return summary
    ? `${TASK_LINK_LINE_PREFIX}${summary}${TASK_LINK_SUMMARY_SEPARATOR}${url}`
    : `${TASK_LINK_LINE_PREFIX}${url}`;
}
