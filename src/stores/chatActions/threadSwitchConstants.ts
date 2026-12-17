/** `[thread-switch]` 诊断日志的具名常量与类型（日志实现见 `threadSwitchLog.ts`）。 */

export const THREAD_SWITCH_LOG_PREFIX = "[thread-switch]";

/** 被包的入口。 */
export const THREAD_SWITCH_ENTRY = {
  SWITCH: "switch",
  CREATE: "create",
  CLOSE_TAB: "close-tab",
  DELETE: "delete",
  GROUP_FOCUS: "group-focus",
  BOOT: "boot",
  /** chatStore 兜底订阅：activeThreadId 变了却不在任何已包入口内。 */
  UNATTRIBUTED: "unattributed",
} as const;
export type ThreadSwitchEntry = (typeof THREAD_SWITCH_ENTRY)[keyof typeof THREAD_SWITCH_ENTRY];

/** 调用方传入的来源；没传时记 `unknown` 并附调用栈里的调用方位置。 */
export const THREAD_SWITCH_REASON = {
  SIDEBAR: "sidebar",
  TAB: "tab",
  SEARCH: "search",
  /** 点来信 / 来源链接打开对话（`openPeerThread`）。 */
  PEER_LINK: "peer-link",
  /** 别的窗口交过来的对话（`window_open_thread`）。 */
  WINDOW_HANDOFF: "window-handoff",
  /** 系统通知点击（`desktop_notification_activated`）。 */
  NOTIFICATION: "notification",
  /** 渠道投递失败提醒卡上的「打开对话」。 */
  DELIVERY_NOTICE: "delivery-notice",
  /** 任务中心「对话定时」页：跳转来源对话、打开执行对话、在本对话继续。 */
  SCHEDULE_INBOX: "schedule-inbox",
  /** 分屏：某一栏收到 pointerdown（捕获阶段）。 */
  GROUP_POINTER_DOWN: "group-pointerdown",
  /** 分屏：某一栏收到 mousedown（捕获阶段，pointerdown 的兜底）。 */
  GROUP_MOUSE_DOWN: "group-mousedown",
  /** 分屏：某一栏里的元素拿到了 DOM 焦点（含窗口重新获焦、程序调用 focus、焦点还原）。 */
  GROUP_DOM_FOCUS: "group-focus-event",
  /** 换栏后对换入栏的激活对话补一次 switchThread。 */
  GROUP_FOCUS: "group-focus",
  UNKNOWN: "unknown",
} as const;
export type ThreadSwitchReason = (typeof THREAD_SWITCH_REASON)[keyof typeof THREAD_SWITCH_REASON];

/** 换栏事件的补充：`targetInGroup=false` 说明事件来自 portal（React 树冒泡，DOM 不在本栏内）。 */
export interface GroupFocusDetail {
  targetInGroup: boolean;
  /** 只在 focus 事件上有：`relatedTarget` 为 null 多见于窗口重新获焦。 */
  relatedTargetNull?: boolean;
}

/** 关闭 / 删除后 active 的去向（按前后状态推断，不读内部分支）。 */
export const ACTIVE_FALLBACK = {
  KEPT: "kept",
  ADJACENT_TAB: "adjacent_tab",
  FIRST_THREAD: "first_thread",
  NONE: "none",
  OTHER: "other",
} as const;

/** 启动选对话的来源。 */
export const BOOT_PICK_SOURCE = {
  RESTORED_TABS: "restoredTabs",
  PICK_BOOT_THREAD: "pickBootThread",
} as const;
