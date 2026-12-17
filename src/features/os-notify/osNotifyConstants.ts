/**
 * 系统通知设置与新增提醒来源的常量（0.4.6 系统通知方案 `.scratch-review/os-notify/方案.md`）。
 *
 * 设置键和值的格式与宿主 `notify::prefs` 一致：图形版设置页写 UI 偏好，图形版和终端版宿主读同一份，
 * 改了最多 5 秒后生效。开关值是 `"true"` / `"false"`，缺失按默认（全部默认开）。
 */
import type { NotifyTopic } from "../../generated/commands";

/**
 * 系统通知点击目标：宿主通用变体 `DesktopNotifyTarget::Conversation`，形状 `{kind:"conversation", id}`。
 * 待办、逾期、企业通知和同事转发都用它，按 id 前缀区分（宿主不设专用变体，总方案 9.2）。
 */
export const CONVERSATION_NOTIFY_TARGET_KIND = "conversation";

/** 通知主题：设置里按它分开关，请求里带上它（宿主 `NotifyTopic`，snake_case）。 */
export const NOTIFY_TOPIC = {
  CONVERSATION: "conversation",
  ACTION: "action",
  TODO: "todo",
  MESSAGE: "message",
  TASK: "task",
} as const satisfies Record<string, NotifyTopic>;

/** 设置页里主题开关的顺序。 */
export const NOTIFY_TOPIC_ORDER: readonly NotifyTopic[] = [
  NOTIFY_TOPIC.CONVERSATION,
  NOTIFY_TOPIC.ACTION,
  NOTIFY_TOPIC.TODO,
  NOTIFY_TOPIC.MESSAGE,
  NOTIFY_TOPIC.TASK,
];

export const NOTIFY_PREF_KEY = {
  ENABLED: "notify.enabled",
  /** 后接主题值，如 `notify.cat.todo`。 */
  TOPIC_PREFIX: "notify.cat.",
  PREVIEW: "notify.preview",
  SOUND: "notify.sound",
  DND_SCHEDULE: "notify.dnd.schedule",
  /** 临时暂停到（Unix 毫秒）；清除时写空串。 */
  DND_UNTIL: "notify.dnd.until",
  /** 只有前端用：逾期每日提醒（N3，「待办」的子开关）。 */
  OVERDUE_DIGEST: "notify.todo.overdueDigest",
  /** 渠道来信推到手机（D9）：和别的开关相反，只有 `"true"` 才算开，缺省不推；宿主 push_watch 读。 */
  PUSH_CHANNEL_INBOUND: "notify.push.channel_inbound",
} as const;

export const NOTIFY_PREF_TRUE = "true";
export const NOTIFY_PREF_FALSE = "false";
export const NOTIFY_PREF_CLEARED = "";

/** 通知里显示多少内容（宿主 `notify.preview` 三档）。 */
export const NOTIFY_PREVIEW = { FULL: "full", SOURCE: "source", NONE: "none" } as const;
export type NotifyPreviewLevel = (typeof NOTIFY_PREVIEW)[keyof typeof NOTIFY_PREVIEW];
/** 从宽到严；企业上限和用户设置取更靠后的那个。 */
export const NOTIFY_PREVIEW_ORDER: readonly NotifyPreviewLevel[] = [
  NOTIFY_PREVIEW.FULL,
  NOTIFY_PREVIEW.SOURCE,
  NOTIFY_PREVIEW.NONE,
];

/** 免打扰时段打开时预填的时间（用户 12-01 定 D8：默认关，打开时预填 22:00–08:00）。 */
export const DND_DEFAULT_START = "22:00";
export const DND_DEFAULT_END = "08:00";
export const MS_PER_MINUTE = 60_000;
export const MS_PER_HOUR = 60 * MS_PER_MINUTE;
/** 「暂停到明早」的钟点。 */
export const DND_MORNING_HOUR = 8;
/** 「暂停 N 小时」。 */
export const DND_PAUSE_HOURS = 1;
/** 免打扰时段的下拉每隔多少分钟一项。 */
export const DND_TIME_STEP_MINUTES = 30;

/**
 * 新增提醒的合并组 tag（方案第 14 节）：同组用同一个 tag 重发，Windows 原地替换；宿主按 tag 做 60 秒
 * 横幅节流，撤回也认它。
 */
export const OS_NOTIFY_TAG_PREFIX = {
  TODO_OVERDUE: "todo-overdue:",
  THREAD_QUESTION: "thread-question:",
  CHANNEL_PEER: "channel-peer:",
  CHANNEL: "channel:",
  NOTICE: "notice:",
} as const;
const TAG_PART_SEPARATOR = ":";

export const OS_NOTIFY_TAG = {
  TODO_NEW: "todo-new",
  todoOverdue: (day: string) => `${OS_NOTIFY_TAG_PREFIX.TODO_OVERDUE}${day}`,
  threadQuestion: (questionId: string) => `${OS_NOTIFY_TAG_PREFIX.THREAD_QUESTION}${questionId}`,
  channelPeer: (provider: string, peerId: string) =>
    `${OS_NOTIFY_TAG_PREFIX.CHANNEL_PEER}${provider}${TAG_PART_SEPARATOR}${peerId}`,
  channel: (threadId: string) => `${OS_NOTIFY_TAG_PREFIX.CHANNEL}${threadId}`,
  notice: (noticeId: string) => `${OS_NOTIFY_TAG_PREFIX.NOTICE}${noticeId}`,
} as const;

/** 会话目标（`{kind:"conversation", id}`）里本模块认的 id 前缀；宿主当不透明字符串原样回传。 */
export const OS_NOTIFY_TARGET_PREFIX = {
  CHANNEL_PEER: "channel-peer:",
  NOTICE: "notice:",
} as const;

/** 同一渠道会话多久内的来信合成一条（D7）。 */
export const CHANNEL_MERGE_WINDOW_MS = MS_PER_MINUTE;
/** 正文摘要最多几个字（D3）。 */
export const NOTIFY_SNIPPET_MAX_CHARS = 80;
export const NOTIFY_SNIPPET_ELLIPSIS = "…";
/** 提示条里本模块的条目最多留几条（展开只列 5 条，其余在消息里）。 */
export const OS_STRIP_ENTRY_MAX = 20;

/** 渠道来信的内容种类（宿主 `ChannelInboundPayload.content_kind`）。 */
export const CHANNEL_CONTENT_KIND = {
  TEXT: "text",
  IMAGE: "image",
  FILE: "file",
  OTHER: "other",
} as const;

/** 逾期汇总按本机日期去重，日期写成 YYYY-MM-DD。 */
export const DAY_KEY_PAD = 2;
export const DAY_KEY_SEPARATOR = "-";
/** 今天的逾期汇总提醒过了（存日期键，按账号隔离的本机存储），重启后同一天不再提醒。 */
export const OVERDUE_DIGEST_DAY_STORAGE_KEY = "os-notify.overdue-digest-day";
/** 零点过后多等一会再重算，免得计时器早到几毫秒还算成前一天。 */
export const MIDNIGHT_RECHECK_DELAY_MS = 5_000;
