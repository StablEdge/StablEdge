/**
 * 任务中心「对话定时」页（列表 + 运行记录收件箱）的常量。
 *
 * 定时项状态 / 去处 / 运行状态与规则参数名只在上一级 `../constants.ts` 定义一份（取值与宿主
 * `task_sched/thread/vocab.rs` 一致），这里转出给本目录用；定时轮来源标记在
 * `features/chat/system-turn/constants.ts`。
 */
import { RUN_STATUS } from "../constants";

export {
  RUN_STATUS,
  SCHEDULE_STATUS,
  SCHEDULE_TARGET,
  type RunStatus,
  type ScheduleStatus,
  type ScheduleTarget,
} from "../constants";

/** i18n 命名空间：文案随任务中心放在 `tasks`（与规则简述同一个 namespace）。 */
export { SCHEDULE_RULE_I18N_NS as SCHEDULE_I18N_NS } from "../constants";

/** 运行结束时要发系统通知的状态；用户亲手停下的 cancelled 不提醒（同流中止不提醒）。 */
export const RUN_NOTIFY_STATUSES: readonly string[] = [
  RUN_STATUS.SUCCEEDED,
  RUN_STATUS.FAILED,
  RUN_STATUS.NEEDS_ATTENTION,
  RUN_STATUS.SKIPPED,
];

/** 不论窗口是否在前台都通知的状态（等用户处理 / 已错过）。 */
export const RUN_ALWAYS_NOTIFY_STATUSES: readonly string[] = [
  RUN_STATUS.NEEDS_ATTENTION,
  RUN_STATUS.SKIPPED,
];

/** 已结束（不会再变）的状态；只有这些才谈得上「打开即已读」。 */
export const RUN_FINISHED_STATUSES: readonly string[] = [
  ...RUN_NOTIFY_STATUSES,
  RUN_STATUS.CANCELLED,
];

/** 删除定时项时宿主留下的记录状态（还在跑，等结算后照常进收件箱），前端乐观删除时同样留着。 */
export const RUN_LIVE_STATUSES: readonly string[] = [RUN_STATUS.CLAIMED, RUN_STATUS.RUNNING];

/** `thread_schedule_changed.reason` 里前端要单独处理的取值（宿主 `vocab::CHANGE_DELETED`）。 */
export const SCHEDULE_CHANGE_REASON = {
  DELETED: "deleted",
} as const;

/** 筛选里的「全部」。 */
export const FILTER_ALL = "all";

/** 收件箱一页条数（宿主上限 `THREAD_SCHEDULE_RUNS_PAGE_MAX` = 100）。 */
export const RUNS_PAGE_SIZE = 20;

/**
 * 取齐全部未读（消息中心的定时条目与「消息」按钮的件数按全部未读算）：每页取宿主上限，
 * 最多翻这么多页；超出就停翻、记一条告警，按已取到的算。
 */
export const UNREAD_RUNS_PAGE_SIZE = 100;
export const UNREAD_RUNS_MAX_PAGES = 5;

/** 宿主事件到刷新之间的防抖。 */
export const INBOX_REFRESH_DEBOUNCE_MS = 300;

/** 已通知过的 run id 最多记这么多条，超出先丢最早的。 */
export const NOTIFIED_RUNS_MAX = 500;

/** 系统通知的去重键前缀（多窗口同一条 run 只弹一次）。 */
export const RUN_NOTIFY_DEDUPE_PREFIX = "thread-schedule-run:";

/** 任务中心在一级导航里的 id（与 `sidebarNavItems.ts` 一致），未读角标挂在这一行。 */
export const TASK_NAV_ID = "task";

/** 出错条关闭按钮的图标尺寸。表格列、行内操作等布局参数在 `listLayout.ts`。 */
export const SCHEDULE_ACTION_ICON_SIZE = 13;

/** 空态图标尺寸。 */
export const SCHEDULE_EMPTY_ICON_SIZE = 32;
