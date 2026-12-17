/**
 * 消息窗口里的系统提示与提问历史（docs/手机随行配对方案.md §6.21）。
 *
 * 系统提示：桌面画成系统提示行（`SystemTurnNotice`）而不是用户气泡的用户段——子代理结论 / 提问送达、
 * 后台终端到点、跨对话来信、问题表回答回传、插件继续及其它 `systemOrigin`。判定与桌面
 * `MessageBubble` 一致：来信或 `isSystemTurn`。`isUserMessage` 的语义不变（ask / 编辑 / 增量仍依赖它）。
 *
 * 条目 `is_user: false`、`kind: "notice"`，带一句兜底 `text`（旧手机当普通消息显示）。
 * 提问历史在 bridgeQuestionHistory.ts。
 */
import type { ChatSegment } from "../../entities/chat/types";
import { QUESTION_ANSWER_SYSTEM_ORIGIN } from "../../platform/threadQuestionCommands";
import { SYSTEM_ORIGIN_PLUGIN_RESUME } from "../plugin-control/constants";
import { peerPreview, toPeerMessages } from "../peer-inbox/peerMessages";
import { parseSubagentWake, type WakeEntry } from "../background-subagents/subagentWakeText";
import { isSystemTurn, SYSTEM_TURN_SOURCE, systemTurnView } from "../chat/system-turn/systemTurn";
import { segmentHasAttachments } from "../chat/system-turn/userSegmentProjection";
import { questionNosOf } from "../chat/master-slave/question/questionModel";
import { clauseJoiner, labeled, listJoiner, phoneText, quoted } from "./bridgeText";

/** 旧手机兜底的那句话。 */
export const NOTICE_TEXT_LIMIT = 120;
/** 单个子代理结论 / 单封来信的正文。 */
export const NOTICE_ENTRY_BODY_LIMIT = 1500;
/** 一条提示里所有条目正文合计：多个子代理一起送达时也不把消息窗口挤满。 */
export const NOTICE_TOTAL_BODY_LIMIT = 4000;
/** 一条提示最多带几个条目 / 几封来信。 */
export const NOTICE_ITEM_LIMIT = 10;
/** answer / plugin / generic 的正文。 */
export const NOTICE_BODY_LIMIT = 600;

export type NoticeSource = "subagent" | "peer" | "answer" | "plugin" | "generic";

export type MobileNoticeEntry = {
  name: string;
  title: string;
  status: WakeEntry["status"];
  elapsed?: string;
  terminal: boolean;
  body?: string;
  truncated?: true;
};

export type MobileNoticePeer = {
  from_thread_id: string;
  from_title?: string;
  reply: boolean;
  preview: string;
  body: string;
  truncated?: true;
};

export type MobileNotice = {
  source: NoticeSource;
  entries?: MobileNoticeEntry[];
  peers?: MobileNoticePeer[];
  body?: string;
};

export type NoticeMessage = {
  id: string;
  is_user: false;
  kind: "notice";
  text: string;
  notice: MobileNotice;
};

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const flat = (text: string) => text.replace(/\s+/g, " ").trim();

/** 按码点裁（不切断代理对）；裁了 `truncated` 为真。 */
export function clipChars(text: string, limit: number): { text: string; truncated: boolean } {
  const chars = [...text.trim()];
  if (chars.length <= limit) return { text: chars.join(""), truncated: false };
  return { text: `${chars.slice(0, Math.max(0, limit - 1)).join("")}…`, truncated: true };
}

const clipLine = (text: string, limit: number) => clipChars(flat(text), limit).text;

function originOf(segment: ChatSegment): string | undefined {
  const origin: unknown = segment.metadata?.systemOrigin;
  return typeof origin === "string" && origin ? origin : undefined;
}

/**
 * 是否画成系统提示的用户段：`isUserMessage` 排除的（`systemOrigin` / `peerMessages`），加上桌面
 * `isSystemTurn` 认的（没记 origin 的旧唤醒正文、没有正文也没有附件的轮）。
 */
export function isSystemNotice(segment: ChatSegment): boolean {
  if (segment.segType !== "user") return false;
  if (originOf(segment) || segment.metadata?.peerMessages) return true;
  return isSystemTurn({
    role: "user",
    userText: segment.content,
    systemOrigin: undefined,
    hasAttachments: segmentHasAttachments(segment),
  });
}

/** 依次分配正文预算：单条 ≤ `NOTICE_ENTRY_BODY_LIMIT`，合计 ≤ `NOTICE_TOTAL_BODY_LIMIT`。 */
function bodyBudget() {
  let left = NOTICE_TOTAL_BODY_LIMIT;
  return (raw: string): { body: string; truncated: boolean } => {
    const text = raw.trim();
    if (!text) return { body: "", truncated: false };
    if (left <= 0) return { body: "", truncated: true };
    const clipped = clipChars(text, Math.min(NOTICE_ENTRY_BODY_LIMIT, left));
    left -= [...clipped.text].length;
    return { body: clipped.text, truncated: clipped.truncated };
  };
}

function entryLabel(entry: WakeEntry): string {
  return phoneText(`worker.bg.${entry.terminal ? "terminalStatus" : "status"}.${entry.status}`);
}

function subagentNotice(entries: WakeEntry[]): { text: string; notice: MobileNotice } {
  const take = bodyBudget();
  const items = entries.slice(0, NOTICE_ITEM_LIMIT).map((entry): MobileNoticeEntry => {
    const { body, truncated } = take(entry.body);
    return {
      name: entry.name,
      title: entry.title,
      status: entry.status,
      ...(entry.elapsed ? { elapsed: entry.elapsed } : {}),
      terminal: entry.terminal,
      ...(body ? { body } : {}),
      ...(truncated ? { truncated: true as const } : {}),
    };
  });
  const text = entries
    .map((entry) => labeled(entryLabel(entry), `${entry.name}${quoted(entry.title)}`))
    .join(clauseJoiner());
  return { text, notice: { source: "subagent", entries: items } };
}

function peerNotice(segment: ChatSegment): { text: string; notice: MobileNotice } {
  const take = bodyBudget();
  const messages = toPeerMessages(segment.metadata?.peerMessages);
  const peers = messages.slice(0, NOTICE_ITEM_LIMIT).map((message): MobileNoticePeer => {
    const { body, truncated } = take(message.body);
    const title = flat(str(message.from_title));
    return {
      from_thread_id: message.from_thread_id,
      ...(title ? { from_title: title } : {}),
      reply: Boolean(message.in_reply_to),
      preview: clipLine(peerPreview(message.body), NOTICE_TEXT_LIMIT),
      body,
      ...(truncated ? { truncated: true as const } : {}),
    };
  });
  const unknown = phoneText("systemTurn.peerUnknown");
  const titles = [...new Set(messages.map((m) => flat(str(m.from_title)) || unknown))];
  const fallbackTitle = titles.length > 0 ? titles.join(listJoiner()) : unknown;
  const notice: MobileNotice = { source: "peer", peers };
  // 标了来信但解析不出（格式不对）：与桌面一样退回原文。
  if (peers.length === 0) withBody(notice, segment.content);
  return { text: labeled(phoneText("peer.badge"), fallbackTitle), notice };
}

function withBody(notice: MobileNotice, content: string): MobileNotice {
  const body = clipChars(content, NOTICE_BODY_LIMIT).text;
  if (body) notice.body = body;
  return notice;
}

function plainNotice(
  segment: ChatSegment,
  source: NoticeSource,
): {
  text: string;
  notice: MobileNotice;
} {
  const notice = withBody({ source }, segment.content);
  if (source === "answer") {
    const nos = questionNosOf(segment.metadata?.questionAnswers);
    const text =
      nos.length > 0
        ? phoneText("masterSlave.question.answerTag", { no: nos.join(listJoiner()) })
        : phoneText("systemTurn.label");
    return { text, notice };
  }
  if (source === "plugin") return { text: phoneText("systemTurn.pluginTitle"), notice };
  return { text: phoneText("systemTurn.label"), notice };
}

/** 系统提示条目；不是系统提示的段返回 null。 */
export function noticeOf(segment: ChatSegment): NoticeMessage | null {
  if (!isSystemNotice(segment)) return null;
  const origin = originOf(segment);
  const view = systemTurnView({ userText: segment.content, systemOrigin: origin });
  let built: { text: string; notice: MobileNotice };
  if (segment.metadata?.peerMessages || view.source === SYSTEM_TURN_SOURCE.PEER) {
    built = peerNotice(segment);
  } else if (view.source === SYSTEM_TURN_SOURCE.SUBAGENT) {
    const entries = parseSubagentWake(segment.content);
    // 解析不出唤醒条目（格式变了等）：按 generic 发原文。
    built = entries.length > 0 ? subagentNotice(entries) : plainNotice(segment, "generic");
  } else if (origin === QUESTION_ANSWER_SYSTEM_ORIGIN) {
    built = plainNotice(segment, "answer");
  } else if (origin === SYSTEM_ORIGIN_PLUGIN_RESUME || view.source === SYSTEM_TURN_SOURCE.PLUGIN) {
    built = plainNotice(segment, "plugin");
  } else {
    built = plainNotice(segment, "generic");
  }
  return {
    id: segment.id,
    is_user: false,
    kind: "notice",
    text: clipLine(built.text, NOTICE_TEXT_LIMIT),
    notice: built.notice,
  };
}
