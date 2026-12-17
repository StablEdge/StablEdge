/**
 * 关闭标签时是否顺手删掉「新建后什么都没做」的空对话（Q349）。纯判定，不读 store。
 *
 * 必须同时满足才删：没有任何消息、不在分叉关系里、未置顶、没在其它栏 / 窗口开着、没有草稿；
 * 另外有在途流、后台活、绑定（插件 / 任务 / 主从 / CI / 专注 / 子抽屉）、来自远端渠道、
 * 有工作树、消息是否为空还不确定时一律保留。
 */

export const EMPTY_THREAD_KEEP = {
  /** 不是侧栏里的普通对话（找不到、子代理线程、任务编排隐藏线程）。 */
  NOT_PLAIN: "notPlain",
  HAS_MESSAGES: "hasMessages",
  /** 消息还没读进来（或读失败），不知道是不是空的。 */
  MESSAGES_UNKNOWN: "messagesUnknown",
  FORK: "fork",
  PINNED: "pinned",
  OPEN_ELSEWHERE: "openElsewhere",
  DRAFT: "draft",
  RUNNING: "running",
  BACKGROUND: "background",
  BOUND: "bound",
  REMOTE: "remote",
  WORKTREE: "worktree",
} as const;

export type EmptyThreadKeepReason = (typeof EMPTY_THREAD_KEEP)[keyof typeof EMPTY_THREAD_KEEP];

export interface EmptyThreadFacts {
  plainThread: boolean;
  /** 已知的消息条数（宿主 msgCount、已载入分段、分页总数里取大的）。 */
  messageCount: number;
  messagesKnown: boolean;
  /** 自己是分叉出来的，或有别的对话从它分叉。 */
  inForkRelation: boolean;
  /** 侧栏置顶或标签前置。 */
  pinned: boolean;
  openInOtherPane: boolean;
  /** 别的窗口可能也开着它（多窗口时全局对话 / 别窗口占用的项目）。 */
  openInOtherWindow: boolean;
  /** 输入框文字、附件 / 引用 chip、落盘草稿、内存草稿副本、排队写入、排队待发消息。 */
  hasDraft: boolean;
  running: boolean;
  hasBackgroundWork: boolean;
  bound: boolean;
  remote: boolean;
  hasWorktree: boolean;
}

/** 该保留时给出原因；可以删返回 null。 */
export function emptyThreadKeepReason(facts: EmptyThreadFacts): EmptyThreadKeepReason | null {
  if (!facts.plainThread) return EMPTY_THREAD_KEEP.NOT_PLAIN;
  if (facts.messageCount > 0) return EMPTY_THREAD_KEEP.HAS_MESSAGES;
  if (!facts.messagesKnown) return EMPTY_THREAD_KEEP.MESSAGES_UNKNOWN;
  if (facts.inForkRelation) return EMPTY_THREAD_KEEP.FORK;
  if (facts.pinned) return EMPTY_THREAD_KEEP.PINNED;
  if (facts.openInOtherPane || facts.openInOtherWindow) return EMPTY_THREAD_KEEP.OPEN_ELSEWHERE;
  if (facts.hasDraft) return EMPTY_THREAD_KEEP.DRAFT;
  if (facts.running) return EMPTY_THREAD_KEEP.RUNNING;
  if (facts.hasBackgroundWork) return EMPTY_THREAD_KEEP.BACKGROUND;
  if (facts.bound) return EMPTY_THREAD_KEEP.BOUND;
  if (facts.remote) return EMPTY_THREAD_KEEP.REMOTE;
  if (facts.hasWorktree) return EMPTY_THREAD_KEEP.WORKTREE;
  return null;
}
