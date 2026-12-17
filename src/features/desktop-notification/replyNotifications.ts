/**
 * 「已回复」系统通知上的对话信息与收回（用户 12-09 定乙：窗口在前台、看的不是这个对话也弹系统通知）。
 *
 * - 标题写「标题 · 对话名」，正文写本轮回复的第一行，让人看得出是哪个对话答完了、说了什么。
 * - 同一对话共用一个 tag（`reply:<对话 id>`），连续答完时新的替换旧的，只留最新一条。
 * - 用户切到这个对话（窗口有焦点且展示着它）后，按同一个 tag 撤回这条通知。
 */
import { retractDesktopNotification, threadNotifyTarget } from "../../platform/notification";
import {
  REPLY_EXCERPT_ELLIPSIS,
  REPLY_EXCERPT_MAX_CHARS,
  REPLY_NOTIFY_TAG_PREFIX,
} from "./turnSummaryConstants";

const CODE_FENCE = /^\s*(```|~~~)/;
/** 表格分隔行 `|---|:-:|`，也盖住分割线 `---`。 */
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
/** 标题行：只在正文里没有别的文字时才用它。 */
const HEADING = /^\s*#{1,6}\s/;
/** 行首的标题、引用、列表记号（可叠加，如 `> - `）。 */
const LINE_MARKERS = /^\s*(?:(?:#{1,6}|>|[-*+]|\d+[.)])\s+)+/;
/** 行内的加粗、斜体、行内代码、删除线记号。 */
const INLINE_MARKS = /[*_`~]+/g;

/**
 * Markdown 正文的第一行可读文字：跳过空行、代码围栏、表格分隔行和标题，去掉行首和行内的记号；
 * 整段只有标题时用第一个标题。
 */
export function firstReadableLine(markdown: string): string {
  let heading = "";
  for (const raw of markdown.split("\n")) {
    if (CODE_FENCE.test(raw) || TABLE_RULE.test(raw)) continue;
    const line = raw.replace(LINE_MARKERS, "").replace(INLINE_MARKS, "").trim();
    if (!line) continue;
    if (!HEADING.test(raw)) return line;
    heading ||= line;
  }
  return heading;
}

/** 回复的第一行，截到 {@link REPLY_EXCERPT_MAX_CHARS} 字；没有可写的内容时为空串。 */
export function replyExcerpt(reply: string): string {
  const chars = Array.from(firstReadableLine(reply).replace(/\s+/g, " "));
  if (chars.length <= REPLY_EXCERPT_MAX_CHARS) return chars.join("");
  return `${chars.slice(0, REPLY_EXCERPT_MAX_CHARS).join("")}${REPLY_EXCERPT_ELLIPSIS}`;
}

export function replyNotificationTag(threadId: string): string {
  return `${REPLY_NOTIFY_TAG_PREFIX}${threadId}`;
}

/** 发过「已回复」通知、还没撤回的对话。 */
const notifiedThreads = new Set<string>();

export function noteReplyNotified(threadId: string): void {
  if (threadId) notifiedThreads.add(threadId);
}

/** 用户看到了这些对话：撤回它们的「已回复」通知（tag、target 与发出时一致）。 */
export function retractSeenReplies(threadIds: readonly string[]): void {
  for (const threadId of threadIds) {
    if (!notifiedThreads.delete(threadId)) continue;
    void retractDesktopNotification(replyNotificationTag(threadId), threadNotifyTarget(threadId));
  }
}

/** 本窗口有焦点时撤回展示着的对话的通知；没焦点时用户没在看，留着。 */
export function retractSeenRepliesIfFocused(threadIds: readonly string[]): void {
  if (typeof document !== "undefined" && document.hasFocus()) retractSeenReplies(threadIds);
}

/** 切换账号 / 测试：清空登记。 */
export function resetReplyNotifications(): void {
  notifiedThreads.clear();
}
