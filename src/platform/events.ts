/**
 * 跨进程 / 跨窗口事件名的前端常量字典。
 *
 * 对应 `docs/工程化落地标准.md`：
 * - §2.3：所有跨进程/跨窗口 `event` 必须登记名称与 payload 结构。
 * - §2.5：业务源码禁止直接写事件名字面量；`emit` / `listen` / `emitTo` 的首参必须来自本文件。
 *
 * 真相源对照：`docs/events.md` —— 事件登记册。
 *
 * 事件分类（与 `docs/events.md` §1 规则一致）：
 * - `HOST`：宿主 Rust 侧 `AppHandle::emit*` / `emit_to` 发往前端的事件。
 *   sidecar 要通知前端必须先经宿主转发；**禁止** sidecar → 前端直连。
 * - `UI`：前端自发自听、用于跨窗口/跨模块同步的事件。宿主不消费、sidecar 不感知。
 *
 * 新增事件的前置条件：
 * 1. 先登记到 `docs/events.md`；
 * 2. 再在本文件添加常量 + payload type；
 * 3. 最后落代码。
 */

/** Tauri 原生 webview 事件（`tauri://*`），不进 `docs/events.md`；见 `tauriEvents.ts`。 */
export {
  TAURI_EVENT,
  type TauriDragDropEvent,
  type TauriDragEnterEvent,
  type TauriDragLeaveEvent,
  type TauriDragOverEvent,
  type TauriEventName,
  type TauriEventPayloadMap,
} from "./tauriEvents";

import { HOST_EVENT } from "../generated/ipc_constants";
import { ABILITY_HOST_EVENT, type AbilityHostEventPayloadMap } from "./abilityEvents";
import { AUTH_HOST_EVENT, type AuthHostEventPayloadMap } from "./authEvents";
import { ISSUE_HOST_EVENT, type IssueHostEventPayloadMap } from "./issueEvents";
import { GROUPED_HOST_EVENT, type GroupedHostEventPayloadMap } from "./hostEventGroups";
import { MOBILE_HOST_EVENT, type MobileHostEventPayloadMap } from "./mobileEvents";
import { FOCUS_HOST_EVENT, type FocusHostEventPayloadMap } from "./focusEvents";
import { ME_CORE_HOST_EVENT, type MeCoreHostEventPayloadMap } from "./meCoreEvents";
import type { AgentStreamEvent } from "./agentSseEvents";
import { THREAD_HOST_EVENT, type ThreadHostEventPayloadMap } from "./threadEvents";
import { RELAY_HOST_EVENT, type RelayHostEventPayloadMap } from "./pluginWindowRelayEvents";
import {
  BROWSER_ACTING_HOST_EVENT,
  type BrowserActingHostEventPayloadMap,
} from "./browserActingEvents";
import { SHARE_UI_EVENT, type ShareUiEventPayloadMap } from "./shareEvents";
import { CORE_UI_EVENT, type CoreUiEventPayloadMap } from "./uiEvents";

/**
 * 事件名聚合字典。
 *
 * 常量值由 `src/generated/ipc_constants.ts`（Rust codegen 产物）提供，
 * 本对象只做结构装配与补充文档。
 */
export const EVENT = {
  /** 宿主 Rust → 前端（`AppHandle::emit*` / `emit_to`） */
  HOST: {
    /** sidecar SSE 透传的 agent 流事件，详见 `docs/events.md` §2.1。 */
    AGENT_STREAM: HOST_EVENT.AGENT_STREAM,
    /** sidecar 就绪事件（§2.3）。**冷启动保证**：listen 注册后需调用 `CMD.SIDECAR_LIFECYCLE_STATE` 补读快照。 */
    SIDECAR_READY: HOST_EVENT.SIDECAR_READY,
    /** sidecar 启动 / 后置初始化 / 健康探活失败事件；**冷启动保证**同 `SIDECAR_READY`，详见 `docs/events.md` §2.4。 */
    SIDECAR_FAILED: HOST_EVENT.SIDECAR_FAILED,
    /** sidecar 崩溃后宿主正在自动重启（10 分钟最多 3 次），详见 `docs/events.md` §2.4。 */
    SIDECAR_RESTARTING: HOST_EVENT.SIDECAR_RESTARTING,
    /** 内嵌浏览器标签页面跳转，详见 `docs/events.md` §2.5。 */
    BROWSER_TAB_NAVIGATED: HOST_EVENT.BROWSER_TAB_NAVIGATED,
    /** 内嵌浏览器标签的新窗口请求（target=_blank / window.open），详见 `docs/events.md` §2.6。 */
    BROWSER_TAB_OPEN_REQUESTED: HOST_EVENT.BROWSER_TAB_OPEN_REQUESTED,
    /** 内嵌浏览器标签原生下载完成（右键另存为等），详见 `docs/events.md` §2.7。 */
    BROWSER_TAB_DOWNLOADED: HOST_EVENT.BROWSER_TAB_DOWNLOADED,
    /** 内嵌浏览器标签页面标题变更（document.title），详见 `docs/events.md` §2.8。 */
    BROWSER_TAB_TITLE_CHANGED: HOST_EVENT.BROWSER_TAB_TITLE_CHANGED,
    /** Agent 浏览器工具请求打开/复用编辑区内置浏览器标签。 */
    BROWSER_TOOL_OPEN_REQUESTED: HOST_EVENT.BROWSER_TOOL_OPEN_REQUESTED,
    /** Agent 浏览器工具请求关闭编辑区内置浏览器标签。 */
    BROWSER_TOOL_CLOSE_REQUESTED: HOST_EVENT.BROWSER_TOOL_CLOSE_REQUESTED,
    /** 内嵌浏览器原生历史菜单：选中某条历史（payload = URL 字符串）。 */
    BROWSER_HISTORY_MENU_PICK: HOST_EVENT.BROWSER_HISTORY_MENU_PICK,
    /** 内嵌浏览器原生历史菜单：选中「清空历史」（无 payload）。 */
    BROWSER_HISTORY_CLEARED: HOST_EVENT.BROWSER_HISTORY_CLEARED,
    /**
     * OS 系统主题变化（Windows/macOS 系统级明暗切换）。payload 为
     * `"light"` / `"dark"`，与 `CMD.WINDOW_GET_SYSTEM_THEME` 返回值同一 wire
     * 形状。`themeStore` 在"外观 = 跟随系统"模式下据此实时刷新 `isDark`，
     * 替代不可靠的 `matchMedia` `change` 事件。
     */
    SYSTEM_THEME_CHANGED: HOST_EVENT.SYSTEM_THEME_CHANGED,
    /**
     * 内嵌浏览器标签检测到可见登录表单（用户名/密码输入框），详见
     * `docs/events.md` §2.12。前端据此查询密码保管箱（`CMD.BROWSER_CREDENTIAL_FIND_FOR_DOMAIN`），
     * 有匹配账号则展示"使用已保存账号自动登录"提示条。
     */
    BROWSER_TAB_LOGIN_FORM_DETECTED: HOST_EVENT.BROWSER_TAB_LOGIN_FORM_DETECTED,
    /**
     * SSH 远程连接状态变更（remote/ 模块），详见 `docs/events.md` §2.13。
     * payload `status` ∈ `connecting` / `connected` / `reconnecting` /
     * `disconnected` / `failed`；侧栏 / 状态条据此渲染远程项目连接状态。
     */
    SSH_CONNECTION_STATE: HOST_EVENT.SSH_CONNECTION_STATE,
    /** 联调成员间文件/目录复制的扫描与字节进度。 */
    FILE_TRANSFER_PROGRESS: HOST_EVENT.FILE_TRANSFER_PROGRESS,
    /** 云盘下载后打开的字节进度（按 requestId 区分）。 */
    CLOUD_OPEN_PROGRESS: HOST_EVENT.CLOUD_OPEN_PROGRESS,
    /** 输入框听写会话事件（电平 / 转写阶段 / 结果 / 终态），详见 `docs/events.md` §2.60。 */
    VOICE_INPUT_EVENT: HOST_EVENT.VOICE_INPUT_EVENT,
    /**
     * 定时任务到期（task_sched 调度器），详见 `docs/events.md` §2.13。
     * 宿主已预创建 `queued` run 记录；前端 taskStore 据此加载任务定义并
     * 执行节点图，执行完用同一 `run_id` 覆盖写终态记录。
     */
    TASK_DUE: HOST_EVENT.TASK_DUE,
    /**
     * 任务运行记录变更（任何 run 记录落盘后广播），详见
     * `docs/events.md` §2.14。任务中心据此刷新列表徽标与运行记录。
     */
    TASK_RUN_CHANGED: HOST_EVENT.TASK_RUN_CHANGED,
    /**
     * skill 安装提交完成、外部目录导入完成或宿主文件监听发现变更后广播。
     * 前端收到后只重读 skill_db_list，不再调用旧 sidecar 同步入口。
     */
    SKILLS_REGISTRY_CHANGED: HOST_EVENT.SKILLS_REGISTRY_CHANGED,
    /** Agent/Host 请求打开、关闭 Plugin Workspace 或投递结构化事件。 */
    PLUGIN_WORKSPACE_ACTION: HOST_EVENT.PLUGIN_WORKSPACE_ACTION,
    /** 远端控制（渠道）对话落库后广播，前端据此重拉对话列表。 */
    CHANNEL_THREAD_CHANGED: HOST_EVENT.CHANNEL_THREAD_CHANGED,
    /** 远端投递因白名单失败码没送达（被动回复窗口过期等），详见 §2.45。 */
    CHANNEL_DELIVERY_NOTICE: HOST_EVENT.CHANNEL_DELIVERY_NOTICE,
    /** 分叉出了新对话（会话 Fork / 子执行线转对话）；其它窗口重拉对话列表，详见 §2.21。 */
    THREAD_FORKED: HOST_EVENT.THREAD_FORKED,
    /** 用户点击了系统通知卡片；宿主已聚焦主窗口，前端据 target 切页，详见 §2.16。 */
    DESKTOP_NOTIFICATION_ACTIVATED: HOST_EVENT.DESKTOP_NOTIFICATION_ACTIVATED,
    /** 某个窗口切换了账号作用域；其它窗口需要重载，详见 §2.17。 */
    ACCOUNT_SCOPE_CHANGED: HOST_EVENT.ACCOUNT_SCOPE_CHANGED,
    /** 「对话 → 窗口」登记变了（全量广播）；各窗口整表替换缓存，详见 §2.18。 */
    WINDOW_THREAD_OWNERS_CHANGED: HOST_EVENT.WINDOW_THREAD_OWNERS_CHANGED,
    /** 某个窗口拖动重排了侧栏项目；各窗口重拉项目清单以保持顺序一致。 */
    WORKSPACE_ORDER_CHANGED: HOST_EVENT.WORKSPACE_ORDER_CHANGED,
    /** 某个窗口对仓库做了写操作（提交 / 推送 / 合并 / 切换…）；各窗口按仓库根刷新，详见 §2.22。 */
    GIT_REPO_CHANGED: HOST_EVENT.GIT_REPO_CHANGED,
    /** CI/CD 运行状态变化（含新出现 / 未触发）；广播到所有窗口，详见 §2.23。 */
    CICD_RUN_UPDATED: HOST_EVENT.CICD_RUN_UPDATED,
    /** CI/CD 产物下载进度（只发给发起下载的窗口），详见 §2.24。 */
    CICD_DOWNLOAD_PROGRESS: HOST_EVENT.CICD_DOWNLOAD_PROGRESS,
    /** 某个对话的子代理分支变了；加载过该对话分支的窗口重拉列表，详见 §2.25。 */
    SANDBOX_BRANCHES_CHANGED: HOST_EVENT.SANDBOX_BRANCHES_CHANGED,
    /** 岛形态下用户点了任务栏固定图标 / Dock / 托盘；前端展开胶囊，详见 §2.26。 */
    ISLAND_REVEAL_REQUESTED: HOST_EVENT.ISLAND_REVEAL_REQUESTED,
    /** 任务栏「关闭窗口」/ Alt+F4 且关闭行为为「询问」；主窗口弹关闭确认框，详见 §2.28。 */
    MAIN_CLOSE_REQUESTED: HOST_EVENT.MAIN_CLOSE_REQUESTED,
    /** 托盘菜单「退出」：先检查未保存的文件再回话宿主，payload 为请求号，详见 §2.28.1。 */
    TRAY_EXIT_REQUESTED: HOST_EVENT.TRAY_EXIT_REQUESTED,
    /** 本窗口被拉到前台、要切到它打开着的某条对话（仅发给目标窗口），详见 §2.18。 */
    WINDOW_FOCUS_THREAD: HOST_EVENT.WINDOW_FOCUS_THREAD,
    ...FOCUS_HOST_EVENT, // 专注盯梢事件（§2.19），见 focusEvents.ts。
    /** 某条对话有了待投递的跨对话消息（或认领被释放），详见 §2.27。 */
    PEER_INBOX_CHANGED: HOST_EVENT.PEER_INBOX_CHANGED,
    /** Agent 新建了一条对话（`conversation(action="create")`），详见 §2.29。 */
    CONVERSATION_CREATED: HOST_EVENT.CONVERSATION_CREATED,
    /** 某条对话的会话级记忆有了增删改，详见 §2.30。 */
    THREAD_MEMORY_CHANGED: HOST_EVENT.THREAD_MEMORY_CHANGED,
    ...MOBILE_HOST_EVENT, // 手机随行事件（§2.31），见 mobileEvents.ts。
    ...ABILITY_HOST_EVENT, // 能力页事件（本地 MCP 等），见 abilityEvents.ts。
    ...ME_CORE_HOST_EVENT, // Me 本地模型核心状态（§2.77），见 meCoreEvents.ts。
    /** 插件独立窗口打开 / 关闭 / 聚焦 / 失焦（广播，不含 label 与 token），详见 §2.34。 */
    PLUGIN_WINDOW_CHANGED: HOST_EVENT.PLUGIN_WINDOW_CHANGED,
    /** 问题表（P3a）：主对话的问题有变化 / 有回答等着回传到某条对话。 */
    THREAD_QUESTION_CHANGED: HOST_EVENT.THREAD_QUESTION_CHANGED,
    THREAD_QUESTION_INBOX_CHANGED: HOST_EVENT.THREAD_QUESTION_INBOX_CHANGED,
    /** 某条对话的红色错误条被写入或清掉，详见 §2.37。 */
    THREAD_ERROR_NOTICE_CHANGED: HOST_EVENT.THREAD_ERROR_NOTICE_CHANGED,
    ...ISSUE_HOST_EVENT, // 待办任务事件（任务、投递、同步、待接入、外部决定），见 issueEvents.ts。
    /** 统一同步：某个域在本机落地了新版本，详见 §2.40。 */
    SYNC_DOMAIN_UPDATED: HOST_EVENT.SYNC_DOMAIN_UPDATED,
    /** 监听中的项目目录有变化（去抖合并后一批，只发给登记该根的窗口），详见 §2.46。 */
    FS_WATCH_CHANGED: HOST_EVENT.FS_WATCH_CHANGED,
    /** macOS 合盖继续工作的状态变了（全窗口广播），详见 §2.77。 */
    LID_AWAKE_STATUS_CHANGED: HOST_EVENT.LID_AWAKE_STATUS_CHANGED,
    ...THREAD_HOST_EVENT, // 对话级事件（安全档、主从关联），见 threadEvents.ts。
    ...BROWSER_ACTING_HOST_EVENT, // Agent 操作用户标签的指示条事件，见 browserActingEvents.ts。
    ...AUTH_HOST_EVENT, // 登录会话失效（他处改密等），见 authEvents.ts。
    ...GROUPED_HOST_EVENT, // 用户主题、办公室与团队等分组事件，见 hostEventGroups.ts。
    ...RELAY_HOST_EVENT, // Q459 窗口中继（§2.57）与 0.4.6 包裹拖拽，见 pluginWindowRelayEvents.ts。
    /** 插件窗口间通信（W4）：`emit_to` 定向投递，不广播，详见 docs/events.md §2.41。 */
    PLUGIN_SURFACE_MESSAGE: HOST_EVENT.PLUGIN_SURFACE_MESSAGE,
  },

  /** 前端内部（`@tauri-apps/api/event` 的 `emit` + `listen`） */
  UI: {
    /** 登录态、技能、设置页深链（§3.1–§3.4），拆在 uiEvents.ts。 */
    ...CORE_UI_EVENT,
    /** 同事转发相关（引入当前对话），拆在 shareEvents.ts。 */
    ...SHARE_UI_EVENT,
  },
} as const;

export type HostEventName = (typeof EVENT.HOST)[keyof typeof EVENT.HOST];
export type UiEventName = (typeof EVENT.UI)[keyof typeof EVENT.UI];

/* ------------------------------------------------------------------ *
 * Payload 类型
 *
 * 稳定 payload 由 Rust 真相源 → specta 生成链路产出 TypeScript 类型
 * （`src/generated/commands.ts`），本节仅做 re-export 与别名装配。
 *
 * `AgentStreamEvent` 是受控例外：SSE 透传宽 payload，暂不纳入生成链。
 * ------------------------------------------------------------------ */

import type {
  SidecarReadyPayload,
  SidecarFailedPayload,
  SidecarRestartingPayload,
  SidecarLifecycle,
  BrowserTabNavigatedPayload,
  BrowserTabOpenRequestedPayload,
  BrowserTabDownloadedPayload,
  BrowserTabTitleChangedPayload,
  BrowserToolOpenRequestedPayload,
  BrowserToolCloseRequestedPayload,
  BrowserTabLoginFormDetectedPayload,
  SshConnectionStatePayload,
  TaskDuePayload,
  TaskRunChangedPayload,
  DesktopNotifyTarget,
  VoiceInputEvent,
  GitRepoChangedPayload,
  CicdRunUpdate,
  CicdDownloadProgress,
  SandboxBranchesChangedPayload,
  PeerInboxChangedPayload,
  ConversationCreatedPayload,
  ThreadMemoryChangedPayload,
  PluginWindowChangedPayload,
  ThreadQuestionChangedPayload,
  ThreadQuestionInboxChangedPayload,
  ThreadErrorNoticeChangedPayload,
  SyncDomainUpdatedPayload,
  PluginSurfaceMessagePayload,
  FsWatchChangedPayload,
  LidAwakeStatus,
  WindowThreadOwner,
} from "../generated/commands";

export type { DesktopNotifyTarget, VoiceInputEvent };
import type { DesktopNotificationActivatedEvent } from "./notification";

/** `account_scope_changed` payload：发起切换的窗口 label 与新的作用域版本号。 */
export interface AccountScopeChangedEvent {
  source_window: string;
  revision: number;
}

/** `window_thread_owners_changed` payload：全量登记（含各窗口自己）。 */
export type WindowThreadOwnersChangedEvent = { owners: WindowThreadOwner[] };
/** `window_focus_thread` payload：本窗口要切到的对话。 */
export type WindowFocusThreadEvent = { thread_id: string };

// agent SSE 帧的 type 字典与 payload 形态拆在 agentSseEvents.ts，这里原样再导出。
export {
  SSE_AGENT_EVENT,
  SSE_REASON_ABORTED,
  SSE_REASON_FIELD,
  SSE_STREAM_ID_FIELD,
  SSE_STREAM_THREAD_ID_FIELD,
  SSE_TYPE_DONE,
  SSE_TYPE_ERROR,
  SSE_TYPE_PING,
  type AgentStreamEvent,
} from "./agentSseEvents";

/** `sidecar_ready` payload — 真相源：`src/generated/commands.ts::SidecarReadyPayload`。 */
export type SidecarReadyEvent = SidecarReadyPayload;

/** `sidecar_failed` payload — 真相源：`src/generated/commands.ts::SidecarFailedPayload`。 */
export type SidecarFailedEvent = SidecarFailedPayload;

/** `browser_tab_navigated` payload — 真相源：`src/generated/commands.ts::BrowserTabNavigatedPayload`。 */
export type BrowserTabNavigatedEvent = BrowserTabNavigatedPayload;

/** `browser_tab_open_requested` payload — 真相源：`src/generated/commands.ts::BrowserTabOpenRequestedPayload`。 */
export type BrowserTabOpenRequestedEvent = BrowserTabOpenRequestedPayload;

/** `browser_tab_downloaded` payload — 真相源：`src/generated/commands.ts::BrowserTabDownloadedPayload`。 */
export type BrowserTabDownloadedEvent = BrowserTabDownloadedPayload;

/** `browser_tab_title_changed` payload — 真相源：`src/generated/commands.ts::BrowserTabTitleChangedPayload`。 */
export type BrowserTabTitleChangedEvent = BrowserTabTitleChangedPayload;

/** `browser_tab_login_form_detected` payload — 真相源：`src/generated/commands.ts::BrowserTabLoginFormDetectedPayload`。 */
export type BrowserTabLoginFormDetectedEvent = BrowserTabLoginFormDetectedPayload;

/** `browser_tool_open_requested` payload — 真相源：`src/generated/commands.ts::BrowserToolOpenRequestedPayload`。 */
export type BrowserToolOpenRequestedEvent = BrowserToolOpenRequestedPayload;

/** `browser_tool_close_requested` payload — 真相源：`src/generated/commands.ts::BrowserToolCloseRequestedPayload`。 */
export type BrowserToolCloseRequestedEvent = BrowserToolCloseRequestedPayload;

/** `ssh_connection_state` payload — 真相源：`src/generated/commands.ts::SshConnectionStatePayload`。 */
export type SshConnectionStateEvent = SshConnectionStatePayload;

export interface FileTransferProgressEvent {
  transfer_id: string;
  phase: "scanning" | "transferring" | "completed";
  total_bytes: number;
  transferred_bytes: number;
  total_files: number;
  transferred_files: number;
  current_path: string | null;
}

/** `cloud_open_progress` payload（`totalBytes` 取自对象元数据）。 */
export interface CloudOpenProgressEvent {
  requestId: string;
  receivedBytes: number;
  totalBytes: number;
}

/** `task_due` payload — 真相源：`src/generated/commands.ts::TaskDuePayload`。 */
export type TaskDueEvent = TaskDuePayload;

/** `task_run_changed` payload — 真相源：`src/generated/commands.ts::TaskRunChangedPayload`。 */
export type TaskRunChangedEvent = TaskRunChangedPayload;

/** `skills_registry_changed` payload；revision 用于诊断，刷新以 DB 真值为准。 */
export interface SkillsRegistryChangedEvent {
  reason: string;
  synced_count: number;
}

/** `channel_thread_changed` payload；宿主写完渠道对话后广播。 */
export interface ChannelThreadChangedEvent {
  thread_id: string;
  /**
   * 这条对话此刻是否正在被回答。
   *
   * 一轮会发两次：入站落库后 `true`，回复落库后 `false`。远端轮次跑在宿主里，前端收不
   * 到它的流式事件，只能靠这个标记让侧栏转起来。
   */
  busy: boolean;
}

/** `channel_delivery_notice` payload；不带消息正文，`peer` 是不可逆短摘要。 */
export interface ChannelDeliveryNoticeEvent {
  provider: string;
  account_id: string;
  peer: string;
  error_code: string;
  thread_id?: string;
}

/** `thread_forked` payload；宿主写完分叉出的新对话后广播。 */
export interface ThreadForkedEvent {
  thread_id: string;
  parent_thread_id: string;
}

export interface PluginWorkspaceActionEvent {
  action: "open" | "close" | "emit";
  instance_id?: string | null;
  plugin_id?: string | null;
  workspace_id?: string | null;
  placement?: "replace_files" | "replace_editor" | "replace_both" | null;
  event?: string | null;
  payload?: unknown;
  /** Agent 打开插件时所在的对话；插件锚定到它，只随该对话的消息签发。 */
  thread_id?: string | null;
}

/**
 * `sidecar_lifecycle_state` command 返回体 — 真相源：`src/generated/commands.ts::SidecarLifecycle`。
 *
 * 引入原因详见 `SIDECAR_READY` / `SIDECAR_FAILED` 的"冷启动保证"注释。
 */
export type SidecarLifecycleSnapshot = SidecarLifecycle;

// EVENT.UI 的 payload 形态拆在 uiEvents.ts / shareEvents.ts，这里原样再导出。
export type {
  AuthLogoutEvent,
  AuthTokenUpdatedEvent,
  OpenSettingsEvent,
  SkillsChangedEvent,
} from "./uiEvents";

/* ------------------------------------------------------------------ *
 * 事件 → payload 类型映射：配合 `listen.ts` 的 `listenHostEvent<N>` / `listenUiEvent<N>` 给出强类型 handler。
 * 新增事件必须同步登记进下面两张 map；遗漏会在调用点直接 TS 报错。
 * ------------------------------------------------------------------ */

/** `EVENT.HOST.*` → payload 类型的映射。 */
export interface HostEventPayloadMap
  extends
    ThreadHostEventPayloadMap,
    AbilityHostEventPayloadMap,
    BrowserActingHostEventPayloadMap,
    AuthHostEventPayloadMap,
    IssueHostEventPayloadMap,
    GroupedHostEventPayloadMap,
    MobileHostEventPayloadMap,
    FocusHostEventPayloadMap,
    MeCoreHostEventPayloadMap,
    RelayHostEventPayloadMap {
  [EVENT.HOST.AGENT_STREAM]: AgentStreamEvent;
  [EVENT.HOST.SIDECAR_READY]: SidecarReadyEvent;
  [EVENT.HOST.SIDECAR_FAILED]: SidecarFailedEvent;
  [EVENT.HOST.SIDECAR_RESTARTING]: SidecarRestartingPayload;
  [EVENT.HOST.BROWSER_TAB_NAVIGATED]: BrowserTabNavigatedEvent;
  [EVENT.HOST.BROWSER_TAB_OPEN_REQUESTED]: BrowserTabOpenRequestedEvent;
  [EVENT.HOST.BROWSER_TAB_DOWNLOADED]: BrowserTabDownloadedEvent;
  [EVENT.HOST.BROWSER_TAB_TITLE_CHANGED]: BrowserTabTitleChangedEvent;
  [EVENT.HOST.BROWSER_TOOL_OPEN_REQUESTED]: BrowserToolOpenRequestedEvent;
  [EVENT.HOST.BROWSER_TOOL_CLOSE_REQUESTED]: BrowserToolCloseRequestedEvent;
  // 原生历史菜单：pick 携带 URL 字符串；cleared 无 payload（null）。
  [EVENT.HOST.BROWSER_HISTORY_MENU_PICK]: string;
  [EVENT.HOST.BROWSER_HISTORY_CLEARED]: null;
  /** `"light"` / `"dark"`；见 `EVENT.HOST.SYSTEM_THEME_CHANGED` 上方注释。 */
  [EVENT.HOST.SYSTEM_THEME_CHANGED]: string;
  [EVENT.HOST.BROWSER_TAB_LOGIN_FORM_DETECTED]: BrowserTabLoginFormDetectedEvent;
  [EVENT.HOST.SSH_CONNECTION_STATE]: SshConnectionStateEvent;
  [EVENT.HOST.FILE_TRANSFER_PROGRESS]: FileTransferProgressEvent;
  [EVENT.HOST.VOICE_INPUT_EVENT]: VoiceInputEvent;
  [EVENT.HOST.CLOUD_OPEN_PROGRESS]: CloudOpenProgressEvent;
  [EVENT.HOST.TASK_DUE]: TaskDueEvent;
  [EVENT.HOST.TASK_RUN_CHANGED]: TaskRunChangedEvent;
  [EVENT.HOST.SKILLS_REGISTRY_CHANGED]: SkillsRegistryChangedEvent;
  [EVENT.HOST.PLUGIN_WORKSPACE_ACTION]: PluginWorkspaceActionEvent;
  [EVENT.HOST.CHANNEL_THREAD_CHANGED]: ChannelThreadChangedEvent;
  [EVENT.HOST.CHANNEL_DELIVERY_NOTICE]: ChannelDeliveryNoticeEvent;
  [EVENT.HOST.THREAD_FORKED]: ThreadForkedEvent;
  [EVENT.HOST.DESKTOP_NOTIFICATION_ACTIVATED]: DesktopNotificationActivatedEvent;
  [EVENT.HOST.ACCOUNT_SCOPE_CHANGED]: AccountScopeChangedEvent;
  [EVENT.HOST.WINDOW_THREAD_OWNERS_CHANGED]: WindowThreadOwnersChangedEvent;
  [EVENT.HOST.WORKSPACE_ORDER_CHANGED]: null;
  [EVENT.HOST.GIT_REPO_CHANGED]: GitRepoChangedPayload;
  [EVENT.HOST.CICD_RUN_UPDATED]: CicdRunUpdate;
  [EVENT.HOST.CICD_DOWNLOAD_PROGRESS]: CicdDownloadProgress;
  [EVENT.HOST.SANDBOX_BRANCHES_CHANGED]: SandboxBranchesChangedPayload;
  [EVENT.HOST.ISLAND_REVEAL_REQUESTED]: null;
  [EVENT.HOST.MAIN_CLOSE_REQUESTED]: null;
  [EVENT.HOST.TRAY_EXIT_REQUESTED]: number;
  [EVENT.HOST.WINDOW_FOCUS_THREAD]: WindowFocusThreadEvent;
  [EVENT.HOST.PEER_INBOX_CHANGED]: PeerInboxChangedPayload;
  [EVENT.HOST.CONVERSATION_CREATED]: ConversationCreatedPayload;
  [EVENT.HOST.THREAD_MEMORY_CHANGED]: ThreadMemoryChangedPayload;
  [EVENT.HOST.PLUGIN_WINDOW_CHANGED]: PluginWindowChangedPayload;
  [EVENT.HOST.THREAD_QUESTION_CHANGED]: ThreadQuestionChangedPayload;
  [EVENT.HOST.THREAD_QUESTION_INBOX_CHANGED]: ThreadQuestionInboxChangedPayload;
  [EVENT.HOST.THREAD_ERROR_NOTICE_CHANGED]: ThreadErrorNoticeChangedPayload;
  [EVENT.HOST.SYNC_DOMAIN_UPDATED]: SyncDomainUpdatedPayload;
  [EVENT.HOST.FS_WATCH_CHANGED]: FsWatchChangedPayload;
  [EVENT.HOST.LID_AWAKE_STATUS_CHANGED]: LidAwakeStatus;
  [EVENT.HOST.PLUGIN_SURFACE_MESSAGE]: PluginSurfaceMessagePayload;
}

/** `EVENT.UI.*` → payload 类型的映射。 */
export interface UiEventPayloadMap extends CoreUiEventPayloadMap, ShareUiEventPayloadMap {}
