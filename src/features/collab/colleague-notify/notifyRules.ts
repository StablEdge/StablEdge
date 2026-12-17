/**
 * 同事与待办相关系统通知的统一规则（同事整体方案 §8，用户 11-19 定）。
 *
 * 只有一条规则：应用在前台时不弹系统通知，只更新铃铛和对话里的提示条；在后台时才弹。「前台」由宿主按
 * 发通知的窗口判断（`backgroundOnly`），这一版没有单独的开关。
 *
 * 哪类事件弹、是不是等用户处理、进不进提示条、归设置里哪个开关，都只查这里的表。各来源（同事转发的
 * 通知、派出任务的状态变化、待接入列表）只负责认出事件，不各写一套判断。
 *
 * 0.4.6 系统通知方案（用户 12-01 定）加了逐期、跨对话待答、渠道待批准与来信、企业待处理通知五类：
 * 前台没在看时进提示条（或轻提示），后台弹系统通知，由 `features/os-notify` 发。
 */
import type { NotifyTopic } from "../../../generated/commands";
import { NOTIFY_TOPIC } from "../../os-notify/osNotifyConstants";

export const COLLEAGUE_NOTIFY_EVENT = {
  /** 收到同事转发。 */
  SHARE_RECEIVED: "share_received",
  /** 同事派来任务（带 task 的转发）。 */
  TASK_RECEIVED: "task_received",
  /** 同事的普通回复。 */
  SHARE_REPLIED: "share_replied",
  /** 同事请求我的 Agent 处理（回复里带 agent_request）。 */
  AGENT_REQUEST: "agent_request",
  /** 我派出的任务被接受。 */
  SENT_TASK_ACCEPTED: "sent_task_accepted",
  /** 我派出的任务被交回，等我验收。 */
  SENT_TASK_SUBMITTED: "sent_task_submitted",
  /** 我派出的任务被拒绝，回到我手上。 */
  SENT_TASK_DECLINED: "sent_task_declined",
  /** 待接入来了新单（提醒名单里的外部人员）。 */
  INTAKE_NEW: "intake_new",
  /** 命中规则、已经自动接收的单：只告知，不催处理。 */
  INTAKE_AUTO_ACCEPTED: "intake_auto_accepted",
  /** 本机任务逐期或今天到期，一天一条汇总（N3）。 */
  TODO_OVERDUE: "todo_overdue",
  /** 别的对话里有问题等你回答（N4）。 */
  QUESTION_PENDING: "question_pending",
  /** IM 渠道名单外的新会话等你批准（N5）。 */
  CHANNEL_PEER_PENDING: "channel_peer_pending",
  /** IM 渠道里外部人发来的消息，按会话合并（N6）。 */
  CHANNEL_INBOUND: "channel_inbound",
  /** 铃铛里等你处理的企业通知（审批、额度申请，N7）。 */
  NOTICE_ACTION: "notice_action",
} as const;

export type ColleagueNotifyEvent =
  (typeof COLLEAGUE_NOTIFY_EVENT)[keyof typeof COLLEAGUE_NOTIFY_EVENT];

export interface ColleagueNotifyRule {
  /** 应用在后台时弹不弹系统通知。 */
  toast: boolean;
  /** 等用户处理：Windows 上常驻，带「查看」「关闭」，处理后撤回。其余是看过就行的信息类。 */
  actionRequired: boolean;
  /** 进不进对话里的同事提示条。 */
  strip: boolean;
  /** 归设置里哪个主题开关（系统通知方案第 5 节）。 */
  topic: NotifyTopic;
}

/** 信息类：后台时弹，进提示条。 */
const inform = (topic: NotifyTopic): ColleagueNotifyRule => ({
  toast: true,
  actionRequired: false,
  strip: true,
  topic,
});
/** 等处理类：后台时弹并常驻，进提示条，归「需要你处理」。 */
const ASK: ColleagueNotifyRule = {
  toast: true,
  actionRequired: true,
  strip: true,
  topic: NOTIFY_TOPIC.ACTION,
};
/** 只告知：后台时弹一条，不进提示条（已经处理完了，没有要用户做的事）。 */
const TELL_ONLY: ColleagueNotifyRule = {
  toast: true,
  actionRequired: false,
  strip: false,
  topic: NOTIFY_TOPIC.TODO,
};

const MESSAGE = inform(NOTIFY_TOPIC.MESSAGE);
const TODO = inform(NOTIFY_TOPIC.TODO);

type RuleTable = Readonly<Record<ColleagueNotifyEvent, ColleagueNotifyRule>>;

export const COLLEAGUE_NOTIFY_RULES: RuleTable = {
  [COLLEAGUE_NOTIFY_EVENT.SHARE_RECEIVED]: MESSAGE,
  [COLLEAGUE_NOTIFY_EVENT.TASK_RECEIVED]: TODO,
  [COLLEAGUE_NOTIFY_EVENT.SHARE_REPLIED]: MESSAGE,
  [COLLEAGUE_NOTIFY_EVENT.AGENT_REQUEST]: ASK,
  [COLLEAGUE_NOTIFY_EVENT.SENT_TASK_ACCEPTED]: TODO,
  [COLLEAGUE_NOTIFY_EVENT.SENT_TASK_SUBMITTED]: TODO,
  [COLLEAGUE_NOTIFY_EVENT.SENT_TASK_DECLINED]: TODO,
  [COLLEAGUE_NOTIFY_EVENT.INTAKE_NEW]: TODO,
  [COLLEAGUE_NOTIFY_EVENT.INTAKE_AUTO_ACCEPTED]: TELL_ONLY,
  [COLLEAGUE_NOTIFY_EVENT.TODO_OVERDUE]: TODO,
  [COLLEAGUE_NOTIFY_EVENT.QUESTION_PENDING]: ASK,
  [COLLEAGUE_NOTIFY_EVENT.CHANNEL_PEER_PENDING]: ASK,
  [COLLEAGUE_NOTIFY_EVENT.CHANNEL_INBOUND]: MESSAGE,
  [COLLEAGUE_NOTIFY_EVENT.NOTICE_ACTION]: ASK,
};

/** 由 `features/os-notify` 发、不在铃铛和待接入列表里的事件；提示条上它们不写「同事」。 */
export const OS_NOTICE_EVENTS: ReadonlySet<ColleagueNotifyEvent> = new Set([
  COLLEAGUE_NOTIFY_EVENT.TODO_OVERDUE,
  COLLEAGUE_NOTIFY_EVENT.QUESTION_PENDING,
  COLLEAGUE_NOTIFY_EVENT.CHANNEL_PEER_PENDING,
  COLLEAGUE_NOTIFY_EVENT.CHANNEL_INBOUND,
  COLLEAGUE_NOTIFY_EVENT.NOTICE_ACTION,
]);

/** 统一规则：这些通知一律只在应用在后台时弹。 */
export const COLLEAGUE_TOAST_BACKGROUND_ONLY = true;

export function colleagueNotifyRule(event: ColleagueNotifyEvent): ColleagueNotifyRule {
  return COLLEAGUE_NOTIFY_RULES[event];
}
