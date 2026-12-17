/**
 * 新增提醒的文案键（`chat` 命名空间，方案第 13 节）。宿主和终端版也引用其中一部分，所以英文不写复数
 * 变体，件数统一写成「New to-dos: 3」这种格式。标题只写来源和件数，内容放正文：宿主按 `notify.preview`
 * 改写时 `source` 档清正文、`none` 档整条换成 `generic.title`。
 */
import { i18n } from "../../i18n";
import { NOTIFY_SNIPPET_ELLIPSIS, NOTIFY_SNIPPET_MAX_CHARS } from "./osNotifyConstants";

export const OS_NOTIFY_I18N_NS = "chat";

export const OS_NOTIFY_I18N = {
  GENERIC_TITLE: "osNotify.generic.title",
  TODO_NEW_AGENT: "osNotify.todoNew.agent",
  TODO_NEW_SOURCE: "osNotify.todoNew.source",
  TODO_NEW_MIXED: "osNotify.todoNew.mixed",
  TODO_NEW_LATEST: "osNotify.todoNew.latest",
  OVERDUE_ONLY: "osNotify.todoOverdue.overdue",
  OVERDUE_BOTH: "osNotify.todoOverdue.both",
  OVERDUE_DUE_TODAY: "osNotify.todoOverdue.dueToday",
  CHANNEL_PEER_TITLE: "osNotify.channelPeer.title",
  CHANNEL_PEER_BODY: "osNotify.channelPeer.body",
  CHANNEL_INBOUND_ONE: "osNotify.channelInbound.one",
  CHANNEL_INBOUND_MANY: "osNotify.channelInbound.many",
  CHANNEL_INBOUND_IMAGE: "osNotify.channelInbound.image",
  CHANNEL_INBOUND_FILE: "osNotify.channelInbound.file",
  CHANNEL_INBOUND_OTHER: "osNotify.channelInbound.other",
  /** N4 正文：「对话名：问题」；对话名拿不到时只写问题。 */
  QUESTION_BODY: "osNotify.question.body",
  UNKNOWN_CONTACT: "osNotify.unknownContact",
  NOTICE_ACTION: "osNotify.noticeAction",
  DND_SUMMARY: "osNotify.dndSummary",
  BACKLOG: "osNotify.backlog",
} as const;

/** 复用的现有文案：「查看」按钮（chat），N4 的标题（kb，和手机端提醒同一句）。 */
export const OS_NOTIFY_REUSED = {
  VIEW: { ns: "chat", key: "notify.action.view" },
  QUESTION_TITLE: { ns: "kb", key: "channel.mobile.notify.question" },
} as const;

export function reusedText(entry: { ns: string; key: string }): string {
  return i18n.t(entry.key, { ns: entry.ns });
}

/** 渠道显示名（复用远端控制的 `kb:channel.providerName.*`）；没有词条的渠道照原 slug 显示。 */
const PROVIDER_NAME_NS = "kb";
const PROVIDER_NAME_KEY_PREFIX = "channel.providerName.";

export function providerDisplay(provider: string): string {
  return i18n.t(`${PROVIDER_NAME_KEY_PREFIX}${provider}`, {
    ns: PROVIDER_NAME_NS,
    defaultValue: provider,
  });
}

/** 显示名为空时写「未知联系人」。 */
export function contactDisplay(display: string): string {
  return display.trim() || osNotifyText(OS_NOTIFY_I18N.UNKNOWN_CONTACT);
}

export type OsNotifyI18nKey = (typeof OS_NOTIFY_I18N)[keyof typeof OS_NOTIFY_I18N];

export function osNotifyText(key: OsNotifyI18nKey, params?: Record<string, unknown>): string {
  return i18n.t(key, { ns: OS_NOTIFY_I18N_NS, ...params });
}

/** 正文摘要：去掉首尾空白、换行压成空格，超出上限截断加省略号。 */
export function notifySnippet(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);
  if (chars.length <= NOTIFY_SNIPPET_MAX_CHARS) return flat;
  return `${chars.slice(0, NOTIFY_SNIPPET_MAX_CHARS).join("")}${NOTIFY_SNIPPET_ELLIPSIS}`;
}
