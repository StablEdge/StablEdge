/**
 * 对话里的同事提示条（同事整体方案 §8，稿 uiux-1118/colleague-inbox/3-同事提示条）的常量。
 */
import {
  COLLEAGUE_NOTIFY_EVENT,
  type ColleagueNotifyEvent,
} from "../../collab/colleague-notify/notifyRules";

/** 展开后最多列几条，其余到「消息」入口里看。 */
export const STRIP_LIST_MAX = 5;
/** 合成一行时摘要里最多写几条，后面用省略号表示还有。 */
export const STRIP_BRIEF_MAX = 3;

/**
 * 「查看」打开哪里：同事消息、待办页，或系统通知那一套的目标（`NOTICE`，和点系统通知落到同一处，
 * 系统通知方案第 3 节）。
 */
export const STRIP_TARGET = { IM: "im", ISSUES: "issues", NOTICE: "notice" } as const;

/** 打开待办页后落到哪一行：待接受的派任务、待接受的新单、某条任务，或只打开总览。 */
export const STRIP_ROW = {
  OFFER: "offer",
  INTAKE: "intake",
  ISSUE: "issue",
  OVERVIEW: "overview",
} as const;
export type StripRow = (typeof STRIP_ROW)[keyof typeof STRIP_ROW];

/** 条目 id 的前缀：来自铃铛通知的，和来自待接受列表的新单。 */
export const STRIP_ID_PREFIX = { NOTIFICATION: "n:", INTAKE: "intake:", OS: "os:" } as const;
/** 通知条目的到达标记里，通知 id 和 revision 之间的分隔。 */
export const STRIP_STAMP_SEPARATOR = "#";

export const STRIP_I18N_NS = "chat";
export const STRIP_I18N = {
  LABEL: "colleagueStrip.label",
  COUNT: "colleagueStrip.count",
  /** 条目里有不是同事来的，或个人身份时，标签写「提醒」而不写「同事」。 */
  LABEL_NOTICE: "colleagueStrip.labelNotice",
  COUNT_NOTICE: "colleagueStrip.countNotice",
  VIEW: "colleagueStrip.view",
  EXPAND: "colleagueStrip.expand",
  COLLAPSE: "colleagueStrip.collapse",
  DISMISS: "colleagueStrip.dismiss",
  READ_ALL: "colleagueStrip.readAll",
  LIMIT: "colleagueStrip.limit",
  WITH_TITLE: "colleagueStrip.withTitle",
  BRIEF: "colleagueStrip.brief",
  BRIEF_SEPARATOR: "colleagueStrip.briefSeparator",
  BRIEF_MORE: "colleagueStrip.briefMore",
  FALLBACK_COLLEAGUE: "colleagueStrip.fallbackName.colleague",
  FALLBACK_EXTERNAL: "colleagueStrip.fallbackName.external",
} as const;

type EventKeys = Readonly<Partial<Record<ColleagueNotifyEvent, string>>>;

/** 单条和展开列表里「名字」后面那句话。没有列出的事件不进提示条。 */
export const STRIP_LINE_KEY: EventKeys = {
  [COLLEAGUE_NOTIFY_EVENT.SHARE_RECEIVED]: "colleagueStrip.line.shareReceived",
  [COLLEAGUE_NOTIFY_EVENT.TASK_RECEIVED]: "colleagueStrip.line.taskReceived",
  [COLLEAGUE_NOTIFY_EVENT.SHARE_REPLIED]: "colleagueStrip.line.shareReplied",
  [COLLEAGUE_NOTIFY_EVENT.AGENT_REQUEST]: "colleagueStrip.line.agentRequest",
  [COLLEAGUE_NOTIFY_EVENT.SENT_TASK_ACCEPTED]: "colleagueStrip.line.sentTaskAccepted",
  [COLLEAGUE_NOTIFY_EVENT.SENT_TASK_SUBMITTED]: "colleagueStrip.line.sentTaskSubmitted",
  [COLLEAGUE_NOTIFY_EVENT.SENT_TASK_DECLINED]: "colleagueStrip.line.sentTaskDeclined",
  [COLLEAGUE_NOTIFY_EVENT.INTAKE_NEW]: "colleagueStrip.line.intakeNew",
  [COLLEAGUE_NOTIFY_EVENT.TODO_OVERDUE]: "colleagueStrip.line.todoOverdue",
  [COLLEAGUE_NOTIFY_EVENT.QUESTION_PENDING]: "colleagueStrip.line.questionPending",
  [COLLEAGUE_NOTIFY_EVENT.CHANNEL_PEER_PENDING]: "colleagueStrip.line.channelPeerPending",
  [COLLEAGUE_NOTIFY_EVENT.CHANNEL_INBOUND]: "colleagueStrip.line.channelInbound",
  [COLLEAGUE_NOTIFY_EVENT.NOTICE_ACTION]: "colleagueStrip.line.noticeAction",
};

/** 没有名字时的兜底称呼；没列出的按「同事」。 */
export const STRIP_FALLBACK_NAME_KEY: EventKeys = {
  [COLLEAGUE_NOTIFY_EVENT.INTAKE_NEW]: STRIP_I18N.FALLBACK_EXTERNAL,
  [COLLEAGUE_NOTIFY_EVENT.TODO_OVERDUE]: "colleagueStrip.fallbackName.todo",
  [COLLEAGUE_NOTIFY_EVENT.QUESTION_PENDING]: "colleagueStrip.fallbackName.thread",
  [COLLEAGUE_NOTIFY_EVENT.CHANNEL_PEER_PENDING]: "colleagueStrip.fallbackName.contact",
  [COLLEAGUE_NOTIFY_EVENT.CHANNEL_INBOUND]: "colleagueStrip.fallbackName.contact",
  [COLLEAGUE_NOTIFY_EVENT.NOTICE_ACTION]: "colleagueStrip.fallbackName.notice",
};

/** 合成一行时摘要里用的短说法。 */
export const STRIP_BRIEF_KEY: EventKeys = {
  [COLLEAGUE_NOTIFY_EVENT.SHARE_RECEIVED]: "colleagueStrip.short.shareReceived",
  [COLLEAGUE_NOTIFY_EVENT.TASK_RECEIVED]: "colleagueStrip.short.taskReceived",
  [COLLEAGUE_NOTIFY_EVENT.SHARE_REPLIED]: "colleagueStrip.short.shareReplied",
  [COLLEAGUE_NOTIFY_EVENT.AGENT_REQUEST]: "colleagueStrip.short.agentRequest",
  [COLLEAGUE_NOTIFY_EVENT.SENT_TASK_ACCEPTED]: "colleagueStrip.short.sentTaskAccepted",
  [COLLEAGUE_NOTIFY_EVENT.SENT_TASK_SUBMITTED]: "colleagueStrip.short.sentTaskSubmitted",
  [COLLEAGUE_NOTIFY_EVENT.SENT_TASK_DECLINED]: "colleagueStrip.short.sentTaskDeclined",
  [COLLEAGUE_NOTIFY_EVENT.INTAKE_NEW]: "colleagueStrip.short.intakeNew",
  [COLLEAGUE_NOTIFY_EVENT.TODO_OVERDUE]: "colleagueStrip.short.todoOverdue",
  [COLLEAGUE_NOTIFY_EVENT.QUESTION_PENDING]: "colleagueStrip.short.questionPending",
  [COLLEAGUE_NOTIFY_EVENT.CHANNEL_PEER_PENDING]: "colleagueStrip.short.channelPeerPending",
  [COLLEAGUE_NOTIFY_EVENT.CHANNEL_INBOUND]: "colleagueStrip.short.channelInbound",
  [COLLEAGUE_NOTIFY_EVENT.NOTICE_ACTION]: "colleagueStrip.short.noticeAction",
};

export const STRIP_TEST_ID = {
  ROOT: "colleague-strip",
  LIST: "colleague-strip-list",
  ROW: "colleague-strip-row",
} as const;

export const STRIP_ICON_SIZE = 14;
/** 展开的列表浮在提示条上方、左边对齐，和提示条一样宽。 */
export const STRIP_LIST_PLACEMENT = "top-start";
/** 列表和提示条之间的间隔（px）。 */
export const STRIP_LIST_OFFSET_PX = 6;
