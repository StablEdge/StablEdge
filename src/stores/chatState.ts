/**
 * Chat 域 store 契约类型。
 *
 * P6 评审深修第二轮：从 `src/entities/chat/types.ts` 迁回 stores 层，与
 * `entities/auth` 的边界对称——entities 仅承载数据形状（DTO / 渲染数据），
 * 而 store 状态形状（含 actions 签名、`_loaded` 等运行期标志位）属于 store
 * 内部契约，应留在 stores 层；这样 `entities` 既不会被加载 actions 签名
 * 拖入 zustand 维度，也避免下游消费方从 `entities/chat/types` import 时
 * 误把 store API 当成领域 DTO。
 *
 * 落点：独立文件而非内联回 `chatStore.ts`，因为 `agentStreamHandler.ts`
 * 也要消费 `ChatState` 类型——独立文件可避免它为了取类型而 import
 * `chatStore` 实例（带来循环依赖与多余初始化路径）。
 */

import type {
  AgentFileOutput,
  ApprovalScope,
  ChatMode,
  UiChatMode,
  ChatSegment,
  PendingCacheBoundary,
  SendMessageOptions,
  StoredPlan,
  SubagentTabMeta,
  Thread,
  WorkerInfo,
} from "../entities/chat/types";
import type { TabReorderPlacement } from "../shared/ui/WorkspaceTabBar";
import type { DabErrorDecision, DabErrorDetail } from "../entities/errors";
import type { StopReason } from "../generated/commands";
// 下面两处只取类型，必须从叶子模块取：动作 / 日志文件都会 import 本文件，经它们取会成环。
import type { GroupFocusDetail, ThreadSwitchReason } from "./chatActions/threadSwitchConstants";
import type { ErrorReport } from "../features/chat/errors/errorReport";
import type { ThreadContextUsage } from "./chatUsageState";
import type { CreateThreadOptions } from "./chatActions/threadCreateOptions";

// 用量状态形状已按职责移到 `./chatUsageState`；这里原样 re-export，import 路径不变。
export type { ThreadContextUsage, UsageScope } from "./chatUsageState";

/** 会话模式缺省档（与 sidecar `_normalize_chat_mode` 回落值一致）。 */
export const DEFAULT_CHAT_MODE: ChatMode = "agent";

/**
 * `modeByThread` 中"尚未创建会话的新窗口"占位键：用户在空窗口先选档位、
 * 后发首条消息（发送时才 createThread），档位先记在此键下。
 */
export const DRAFT_THREAD_MODE_KEY = "__draft__";

/** 已选、尚未随发送生效的模式切换。 */
export interface StagedModeSwitch {
  /** 最近一次真正发送所用的模式。 */
  fromMode: UiChatMode;
  /** 离开仍在进行的 Complex 时，用户已确认发送时放弃该任务。 */
  abandonConfirmed: boolean;
}

/**
 * 单个 thread 的在途流式运行态。多流并行：每个正在流式的 thread 在
 * `streamingByThread` 里持有一条，互不干扰；切换标签 / 左栏不再中断任何流。
 */
export interface ThreadStreamRuntime {
  /** 正在写入的 assistant turn id；主对话插话后换成续答回合 `-run-N`（`entities/chat/userSteer`）。 */
  turnId: string;
  /** 后端 abort 精确取消所需的 stream id。 */
  streamId: string;
}

/** 会话外瞬时错误提示；禁止持久化或编入模型 history。 */
export interface ChatErrorNotice {
  detail: DabErrorDetail;
  decision: DabErrorDecision;
  streamId: string;
  createdAt: number;
  /**
   * 建条时冻结并脱敏的诊断报告（键 = 「复制详情」的行键），由 `createChatErrorNotice` 生成；
   * 旧数据 / 测试里的字面量没有它时，复制详情现场拼。
   */
  report?: ErrorReport;
}

export interface ThreadRenderPageState {
  segments: ChatSegment[];
  hasMoreBefore: boolean;
  minSeqNo: number | null;
  maxSeqNo: number | null;
  totalCount: number;
  revision: number;
  loadingEarlier: boolean;
}

/** 对话区的一栏：自己的一组标签与当前对话。 */
export interface ChatGroup {
  id: string;
  tabIds: string[];
  activeId: string | null;
}

export interface ChatState {
  threads: Thread[];
  activeThreadId: string | null;
  /**
   * 对话工作区顶部标签页里「已打开」的会话 id（有序，最近打开追加在后）。与
   * `threads`（侧边栏全部会话）解耦：点击侧边栏会话或新建会话会把它加入此列表，
   * 关闭标签页（`closeTab`）只从此列表移除、不删除会话本身。
   */
  openTabIds: string[];
  /**
   * 对话区从左到右的分栏。聚焦栏的实时状态在 `openTabIds` / `activeThreadId`，
   * 它在这里的条目是过期快照；读取用 `chatGroupTabs` / `chatGroupActiveId`。
   */
  chatGroups: ChatGroup[];
  focusedChatGroupId: string;
  /** 前置的对话标签（按对话 id，各栏共用）：排在标签栏最前，普通标签不能拖到它们前面。 */
  pinnedTabIds: string[];
  /** 隐藏子代理线程的对话标签元数据；不进入侧栏 thread 列表。 */
  subagentTabs: Record<string, SubagentTabMeta>;
  segmentsByThread: Record<string, ChatSegment[]>;
  /** UI 专用分页投影；禁止参与模型 history 或全量持久化。 */
  renderPagesByThread: Record<string, ThreadRenderPageState>;
  /** 存在条目表示 `segmentsByThread` 已完整水合；值为读取时的 thread revision。 */
  hydratedRevisionByThread: Record<string, number>;
  /** 消息持久层加载状态；失败态保留后续切换重试能力。 */
  messageLoadStatusByThread: Record<string, "loading" | "loaded" | "failed">;
  fileOutputsByThread: Record<string, AgentFileOutput[]>;
  /** 按 thread 索引的上下文用量快照（用量环数据源），来自 `usage` SSE 事件。 */
  contextUsageByThread: Record<string, ThreadContextUsage>;
  /**
   * 按 thread 索引的在途流式运行态（多流并行的真源）。一个 thread 正在流式
   * 当且仅当此表含其条目。
   */
  streamingByThread: Record<string, ThreadStreamRuntime>;
  /**
   * 当前激活 thread 是否正在流式（`streamingByThread[activeThreadId]` 的镜像）。
   * 仅为 UI 消费便利保留——真源是 `streamingByThread`，切换激活 thread 时按其
   * 重算。
   */
  isStreaming: boolean;
  /** 当前激活 thread 正在流式的 assistant turn id（同上，激活 thread 的镜像）。 */
  currentStreamingTurnId: string | null;
  /** 按 thread 存储的流式状态文案；`statusText` 仅保留为 active thread 镜像。 */
  statusTextByThread: Record<string, string | null>;
  statusText: string | null;
  errorNoticeByThread: Record<string, ChatErrorNotice>;
  /**
   * 后台会话完成后的未读提示。流结束时若该 thread 不是当前激活会话则加入；
   * 用户切换到对应会话后清除，用于标签页红色完成 Badge。
   */
  completedUnreadThreadIds: string[];
  /**
   * 意外中断（流以 error 终止帧收尾：断流、宿主 / sidecar 中途退出、上游报错）且用户没在看的对话；
   * 用户停止（aborted done）与正常 done 不算。清除时机与 `completedUnreadThreadIds` 相同，
   * 另外该对话重新开始一轮流时也清掉。
   */
  interruptedThreadIds: string[];
  /**
   * 按 thread 记忆的会话模式档位。已创建 thread 从 Host 的 `mode_signature`
   * 恢复；尚未发送的草稿仍只存在窗口内，记在 `DRAFT_THREAD_MODE_KEY` 下。
   */
  modeByThread: Record<string, UiChatMode>;
  /** 用户显式选择过模式；用于阻止迟到的 Harness 查询静默覆盖 Lite 意图。 */
  explicitModeByThread: Record<string, true>;
  /** 等待下一次新模式请求及其权威 cache_epoch 事件共同消费的边界。 */
  pendingModeBoundaryByThread: Record<string, PendingCacheBoundary>;
  /**
   * 已选未发送的模式切换。点选只改 `modeByThread`，旧模式、上下文缓存与用量段
   * 原样保留；下一次以该模式发送时才建立边界。切回原模式即撤销。
   */
  stagedModeByThread: Record<string, StagedModeSwitch>;
  /** 模式转换单飞锁的 UI 镜像。 */
  modeTransitioningByThread: Record<string, boolean>;
  _loaded: boolean;
  /** 还没建对话（草稿）时在输入框上选定的项目；null = 全局。 */
  draftWorkspaceUuid: string | null;

  loadConversations: () => Promise<void>;
  /**
   * 重新拉取会话列表（列表本身之外什么都不动）。
   *
   * 与 `loadConversations` 的区别是它**不**改激活会话、标签页与已加载消息：
   * 用于会话在桌面端之外被改动的场合（远端控制聊出来的对话）。传入
   * `threadId` 且它正是当前激活会话时，顺带重读它的消息，让远端刚说的话
   * 直接出现在屏幕上。
   */
  refreshThreadList: (threadId?: string) => Promise<void>;
  createThread: (
    workspaceUuid?: string | null,
    reason?: ThreadSwitchReason,
    options?: CreateThreadOptions,
  ) => string;
  /**
   * 把 `threadId` 截至 `anchorTurnId`（已完成的 assistant 回合）分叉成新对话并在新标签打开；
   * 模式与模型沿用父对话。`worktree` 时新对话在独立 git 工作树里继续。失败返回 null，
   * 原因写进父对话的错误提示。
   */
  forkThread: (
    threadId: string,
    anchorTurnId: string,
    options?: { worktree?: boolean },
  ) => Promise<string | null>;
  /**
   * 把跑完的子执行线复制成正式对话并打开。带记忆的子代理连同主对话截至派发那一轮
   * （`dispatchTurnId`）一起复制；失败返回 null，原因写进主对话的错误提示。
   */
  promoteSubagent: (worker: WorkerInfo, dispatchTurnId: string | null) => Promise<string | null>;
  /**
   * 空对话改绑项目；`threadId` 为 null 时只记下草稿项目，首次发送按它建对话。
   * 已有消息的对话项目锁定，返回 false。
   */
  setThreadWorkspace: (threadId: string | null, workspaceUuid: string | null) => Promise<boolean>;
  switchThread: (id: string, reason?: ThreadSwitchReason) => void;
  /**
   * 选定指定 thread 的模式，仅暂存到下一次发送才生效，不打断在途流。返回 false
   * 表示专注中或用户取消放弃 Complex；`threadId` 为 null 时只更新草稿模式。
   */
  setThreadMode: (
    threadId: string | null,
    mode: UiChatMode,
    options?: { confirmAbandonActiveHarness?: () => Promise<boolean> },
  ) => Promise<boolean>;
  /** 关闭顶部标签页：仅从 `openTabIds` 移除该会话；若关的是当前会话则切到相邻标签。 */
  closeTab: (id: string) => void;
  /** 拖拽重排顶部会话标签：只调整 `openTabIds` 顺序，落点按前置区边界钳制。 */
  reorderTab: (draggedId: string, targetId: string, placement: TabReorderPlacement) => void;
  /** 前置 / 取消前置某栏的标签：移到前置区末尾 / 前置区之后第一位。 */
  togglePinTab: (groupId: string, id: string) => void;
  /** 聚焦某一栏：把它的标签与当前对话换入 `openTabIds` / `activeThreadId`。 */
  focusChatGroup: (groupId: string, reason?: ThreadSwitchReason, detail?: GroupFocusDetail) => void;
  selectTabInGroup: (groupId: string, threadId: string) => void; // 先聚焦该栏再在该栏激活
  /** 向右新开一栏（达上限返回 null）；传 `moveThreadId` 时把聚焦栏里的这条对话移过去。 */
  splitChatGroup: (moveThreadId?: string) => string | null;
  moveThreadToGroup: (groupId: string, threadId: string) => void; // 拖到指定栏：移出别栏、在此激活
  /** 拖到某栏边缘：在 `chatGroups[index]` 处新开 `groupId` 栏并把对话移进去；达上限返回 false。 */
  moveThreadToNewGroup: (threadId: string, groupId: string, index: number) => boolean;
  closeChatGroup: (groupId: string) => void; // 至少保留一栏；关掉后各标签按关标签收尾
  /** 关闭某栏的标签；多栏时关掉最后一个标签即关闭该栏。 */
  closeTabInGroup: (groupId: string, threadId: string) => void;
  /** `cascadeSubagents` 只有用户主动删的入口传 true，连带删子代理对话；自动删除一律不传（Q-286-6）。 */
  deleteThread: (id: string, options?: { cascadeSubagents?: boolean }) => Promise<void>;
  renameThread: (id: string, title: string) => Promise<void>;
  toggleThreadPin: (id: string, isPinned: boolean) => Promise<void>;
  loadMessages: (threadId: string) => Promise<void>;
  loadEarlierMessages: (threadId: string) => Promise<void>;
  /** 连续向前补页直到渲染页覆盖 `targetSeqNo`（导航跨页跳转用）。 */
  loadMessagesAround: (threadId: string, targetSeqNo: number) => Promise<void>;
  ensureThreadHydrated: (threadId: string) => Promise<void>;
  /** 释放全量历史只留尾页；内存与库不一致或仍会被写时不释放，"busy" 稍后可重试。 */
  releaseThreadHistory: (
    threadId: string,
    canRelease?: () => boolean,
  ) => Promise<"released" | "busy" | "skipped">;
  sendMessage: (options: SendMessageOptions) => void;
  /**
   * 停止指定 thread 的流式（缺省为当前激活 thread）；精确取消该 thread 对应
   * 的后端流，不影响其余在途流。`reason` 写进这一轮的中断记录，缺省为用户停止。
   */
  stopStreaming: (threadId?: string, reason?: StopReason) => void;
  dismissErrorNotice: (threadId: string) => void;
  abandonHarness: (threadId: string, plan: StoredPlan) => Promise<void>;

  /**
   * 这一轮之后是否已有可见回答。`assumeAnsweredWhenMissing`（缺省 true）决定内存里
   * 查不到这一轮时的结论：撤回判定须为 true，只想"确认已有回答"的快速路径传 false。
   */
  hasVisibleAiOutput: (
    turnId: string,
    threadId?: string | null,
    options?: { assumeAnsweredWhenMissing?: boolean },
  ) => boolean;
  withdrawTurn: (turnId: string, threadId?: string | null) => Promise<string>;
  branchAndResend: (
    turnId: string,
    newContent: string,
    options?: Omit<SendMessageOptions, "content">,
  ) => Promise<void>;
  executePlan: (
    turnId: string,
    plan: StoredPlan,
    answeredQuestions?: Record<string, string>,
    threadId?: string | null,
  ) => void;
  updatePlanStatus: (planId: string, status: string, threadId?: string | null) => void;
  submitToolApproval: (
    approvalId: string,
    approved: boolean,
    toolName: string,
    scope?: ApprovalScope,
    threadId?: string | null,
  ) => Promise<void>;
  /** 确认卡已过截止时间：把还在等的那张记为 expired 并保存（幂等，已有结局的不动）。 */
  expireApproval: (approvalId: string, threadId?: string | null) => Promise<void>;
  submitQuestionAnswer: (
    questionId: string,
    answer: string,
    threadId?: string | null,
    /** 提问已失效时调用；返回 true 表示回答已改作新消息发出，卡片记为"已转发"。 */
    onExpired?: () => boolean,
  ) => Promise<void>;
}
