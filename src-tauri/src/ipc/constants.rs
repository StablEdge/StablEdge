//! IPC 常量字典：事件名、窗口 label、窗口路由段。详见父模块 `crate::ipc` 的说明。

/// 宿主 → 前端事件名。真相源：`docs/events.md` §2 / §5。
/// 与前端 `src/platform/events.ts` 中 `EVENT.HOST.*` 一一对应；任何一侧增减
/// 都必须同步改另一侧和 `docs/events.md`。
pub mod events {
    /// sidecar SSE 透传的 agent 流事件。详见 `docs/events.md` §2.1。
    pub const AGENT_STREAM: &str = "agent_stream";

    /// sidecar 启动成功事件。payload: `{ generation: u64 }`（详见 `docs/events.md` §2.3）。
    pub const SIDECAR_READY: &str = "sidecar_ready";

    /// sidecar 启动 / 健康探活失败事件。payload: `{ code, message, retryable }`，与 `SerializableError` 对齐。
    pub const SIDECAR_FAILED: &str = "sidecar_failed";

    /// sidecar 意外退出后宿主正在自动重启。payload: `{ attempt: u32 }`；重启完成再发 ready / failed。
    pub const SIDECAR_RESTARTING: &str = "sidecar_restarting";

    /// 内嵌浏览器标签页面跳转事件。详见 `docs/events.md` §2.5。
    ///
    /// payload: `{ tab_id: String, url: String }`。子 WebView 不挂 IPC，宿主用
    /// `on_navigation` 把跳转后 URL 回传前端刷新标签名/地址栏/历史。
    pub const BROWSER_TAB_NAVIGATED: &str = "browser_tab_navigated";

    /// 内嵌浏览器标签的新窗口请求事件（`target=_blank` / `window.open`）。详见 `docs/events.md` §2.6。
    ///
    /// payload: `{ tab_id: String, url: String }`。宿主 `on_new_window` 拦截后
    /// `Deny` 原生弹窗，改由前端在编辑器内新建一个浏览器标签打开该 URL。
    pub const BROWSER_TAB_OPEN_REQUESTED: &str = "browser_tab_open_requested";

    /// 内嵌浏览器标签的原生下载完成事件（右键「图片/链接另存为」等）。详见 `docs/events.md` §2.7。
    ///
    /// payload: `{ tab_id: String, path: String, file_name: String, success: bool }`。
    /// 宿主 `on_download` 把文件落到当前工作区 `downloads/` 子目录后回传，
    /// 前端据此刷新项目文件树并提示。
    pub const BROWSER_TAB_DOWNLOADED: &str = "browser_tab_downloaded";

    /// 内嵌浏览器标签的页面标题变更事件。详见 `docs/events.md` §2.8。
    ///
    /// payload: `{ tab_id: String, title: String }`。子 WebView 不挂 IPC，前端拿
    /// 不到 `document.title`；宿主用 `on_document_title_changed` 回传真实页面标题，
    /// 前端据此替换"按域名推断"的兜底标签名。
    pub const BROWSER_TAB_TITLE_CHANGED: &str = "browser_tab_title_changed";

    /// Agent browser tool requests the frontend to open/reuse an editor browser tab.
    ///
    /// payload: `{ thread_id: String, tab_id: String, url: String, activate: bool }`。
    /// The sidecar emits intent only through the Host; frontend owns editor state.
    pub const BROWSER_TOOL_OPEN_REQUESTED: &str = "browser_tool_open_requested";

    /// Agent browser tool requests the frontend to close its editor browser tab.
    ///
    /// payload: `{ thread_id: String, tab_id: String }`。
    pub const BROWSER_TOOL_CLOSE_REQUESTED: &str = "browser_tool_close_requested";

    /// 内嵌浏览器原生历史菜单：用户选中某条历史项。
    ///
    /// payload: `String`（选中项 URL）。前端据此在当前激活的浏览器标签导航
    /// （复用 `navigate`），宿主侧不直接操作导航。详见
    /// `crate::commands::browser_history_menu`。
    pub const BROWSER_HISTORY_MENU_PICK: &str = "browser_history_menu_pick";

    /// 内嵌浏览器原生历史菜单：用户选中「清空历史」。
    ///
    /// payload: 无（`null`）。前端据此调用 `browserHistoryStore.clear`
    /// （内存 + DB 一并清），宿主侧不直接清 DB。
    pub const BROWSER_HISTORY_CLEARED: &str = "browser_history_cleared";

    /// OS 系统主题变化事件（Windows/macOS 系统级明暗切换，非 App 内主题设置）。
    ///
    /// payload: `String`（`"light"` / `"dark"`，与 `window_get_system_theme`
    /// 命令返回值同一 wire 形状）。由 `app_lifecycle::on_window_event` 监听主窗口
    /// `WindowEvent::ThemeChanged` 转发；前端"外观 = 跟随系统"模式下据此实时
    /// 刷新 `isDark`，不再依赖 WebView `matchMedia` 的 `change` 事件（可靠性
    /// 与初始值准确性均不如原生查询，详见 `commands::window::window_get_system_theme`）。
    pub const SYSTEM_THEME_CHANGED: &str = "system_theme_changed";

    /// 内嵌浏览器标签检测到可见登录表单（用户名/密码输入框）。
    ///
    /// payload: `{ tab_id: String, domain: String }`。宿主注入脚本发现页面
    /// 存在可见的 `input[type=password]` 时，经伪 scheme（见
    /// `crate::commands::browser_login_detect::LOGIN_DETECT_SCHEME`）上报，
    /// 前端据此调用 `browser_credential_find_for_domain` 决定是否展示
    /// "使用已保存账号自动登录" 提示条。V1 只做检测 + 定向填充，不做自动抓取
    /// 新密码（详见 `commands::browser_credential` 模块文档）。
    pub const BROWSER_TAB_LOGIN_FORM_DETECTED: &str = "browser_tab_login_form_detected";

    /// SSH 连接状态变更事件（remote/ 模块）。详见 `docs/events.md` §2.9。
    ///
    /// payload: `{ profile_id: String, status: String, message?: String }`，
    /// `status` ∈ `connected` / `connecting` / `reconnecting` / `disconnected` /
    /// `failed`。由 `remote::connection::ConnectionManager` 在连接生命周期各
    /// 节点 emit，前端侧栏据此渲染远程项目连接状态点。
    pub const SSH_CONNECTION_STATE: &str = "ssh_connection_state";

    /// 定时任务到期事件（task_sched 调度器 → 前端图引擎）。详见 `docs/events.md` §2.13。
    ///
    /// payload: `{ task_id: String, run_id: String }`。调度器 tick 到期并通过
    /// guard 检查后，先落一条 `queued` run 记录再 emit；前端 taskStore 据此
    /// 加载任务定义并执行节点图（设计 §7 触发链）。
    pub const TASK_DUE: &str = "task_due";

    /// 任务运行记录变更事件（`task_run_save` 写路径 → 前端刷新）。详见 `docs/events.md` §2.14。
    ///
    /// payload: `{ task_id: String, run_id: String, status: String }`。
    /// 任何 run 记录落盘（queued / 终态）都会触发，前端任务中心据此刷新
    /// 列表徽标与运行记录（设计 §11）。
    pub const TASK_RUN_CHANGED: &str = "task_run_changed";

    /// Agent/Host 请求前端打开、关闭 Plugin Workspace 或投递结构化事件。
    pub const PLUGIN_WORKSPACE_ACTION: &str = "plugin_workspace_action";

    /// 远端控制（渠道）对话落库后的变更事件。
    ///
    /// payload: `{ thread_id: String }`。渠道轮次由宿主写库，而对话列表只在挂载时
    /// 拉一次——不发这条事件的话，远端聊过的对话要等下次重启才会出现在侧栏。
    pub const CHANNEL_THREAD_CHANGED: &str = "channel_thread_changed";

    /// 一条远端投递因白名单里的失败码没送达（被动回复窗口过期、次数用完等）。详见 `docs/events.md` §2.45。
    ///
    /// payload: `{ provider, account_id, peer, error_code, thread_id? }`；`peer` 是不可逆短摘要，不带消息正文。
    pub const CHANNEL_DELIVERY_NOTICE: &str = "channel_delivery_notice";

    /// 分叉出了一条新对话（会话 Fork 或子执行线转成正式对话）。详见 `docs/events.md` §2.21。
    ///
    /// payload: `{ thread_id: String, parent_thread_id: String }`。发起窗口已自己插入并打开新对话，
    /// 其它窗口据此重拉对话列表。
    pub const THREAD_FORKED: &str = "thread_forked";

    /// 用户点击了系统通知卡片（Windows toast `on_activated`）。详见 `docs/events.md` §2.16。
    ///
    /// payload: `{ target: { kind: "thread", thread_id: String } }`。宿主已先把主窗口
    /// 拉回前台，前端据 `target` 切到对应对话标签页。没带 target 的通知不发此事件。
    pub const DESKTOP_NOTIFICATION_ACTIVATED: &str = "desktop_notification_activated";

    /// 账号作用域真的切换了（登录 / 登出 / 换企业）。详见 `docs/events.md` §2.17。
    ///
    /// payload: `{ source_window: String, revision: u64 }`。切换事务已清理旧账号的
    /// 终端、浏览器标签与流；发起窗口以外的窗口据此整页重载，重新走启动流程。
    pub const ACCOUNT_SCOPE_CHANGED: &str = "account_scope_changed";

    /// 各窗口打开着的对话登记变了（一个对话同一时间只在一个窗口里打开）。详见 `docs/events.md` §2.18。
    ///
    /// payload: `{ owners: WindowThreadOwner[] }`（全量，含各窗口自己）；各窗口过滤掉自己后整表替换缓存。
    pub const WINDOW_THREAD_OWNERS_CHANGED: &str = "window_thread_owners_changed";

    /// 项目清单变了（顺序、改名、置顶、成员等），`commands::workspace_core` 写库后发。详见 `docs/events.md` §2.18。
    ///
    /// 无 payload；各窗口据此重拉 `workspace_get_state`，保持项目清单一致。
    pub const WORKSPACE_ORDER_CHANGED: &str = "workspace_order_changed";

    /// 别的窗口要打开一条本窗口开着的对话：宿主已把本窗口拉到前台，本窗口切到该对话。
    /// 仅 `emit_to` 目标窗口，详见 `docs/events.md` §2.18。
    ///
    /// payload: `{ thread_id: String }`。
    pub const WINDOW_FOCUS_THREAD: &str = "window_focus_thread";

    /// 专注模式锁定的画面变了。详见 `docs/events.md` §2.19。
    ///
    /// payload: `FocusChangePayload`（`focus::watch`）。宿主按格子比亮度判定，停稳或攒够帧
    /// 数才发；没变化不发，也不经过模型。
    pub const FOCUS_CHANGE: &str = "focus_change";

    /// 专注模式的一个盯梢停了（被叫停、目标关闭、连续取帧失败）。详见 `docs/events.md` §2.19。
    ///
    /// payload: `FocusWatchStoppedPayload`（`focus::watch`）。
    pub const FOCUS_WATCH_STOPPED: &str = "focus_watch_stopped";

    /// 专注模式盯的终端出了报错关键词或命令以非 0 退出码结束。详见 `docs/events.md` §2.19。
    ///
    /// payload: `FocusTerminalTriggerPayload`（`focus::terminal_watch`）。同一终端最快一秒一次。
    pub const FOCUS_TERMINAL_TRIGGER: &str = "focus_terminal_trigger";
    /// payload: `FocusRemoteInboundPayload`（`channel::focus_relay`）。绑在专注对话上的渠道会话里，
    /// 认的发送人发来一条消息。
    pub const FOCUS_REMOTE_INBOUND: &str = "focus_remote_inbound";
    /// payload: `FocusFileEventPayload`（`focus::file_watch`）。专注盯的日志文件出了新一类报错
    /// （带命中时的前后文）、同类又出现（累计次数）或读取状态变了。详见 `docs/events.md` §2.19。
    pub const FOCUS_FILE_EVENT: &str = "focus_file_event";

    /// 应用已在运行时收到打开请求（双击 `.seplugin` / `.sdt`，或 Skill 网关请求预览主题）：
    /// 宿主把请求入队后逐条通知最近聚焦的工作区窗口。详见 `docs/events.md` §2.20。
    ///
    /// payload: `OpenRequest { kind, path }`（`commands::file_open`）；前端按 `kind` 调
    /// `app_take_open_requests({ kind })` 取走同类请求：`plugin` 走插件安装审阅，`theme` 走主题导入。
    pub const APP_OPEN_REQUESTED: &str = "app_open_requested";

    /// 状态栏的 git 写操作结束（含失败与冲突）。详见 `docs/events.md` §2.22。
    ///
    /// payload: `GitRepoChangedPayload { root, reason }`；广播到所有窗口，各窗口按仓库根刷新
    /// `gitStore`、分支面板、提交弹窗与冲突面板。
    pub const GIT_REPO_CHANGED: &str = "git_repo_changed";

    /// CI/CD tracker 发现运行状态变化（含新出现 / 未触发）。详见 `docs/events.md` §2.23。
    ///
    /// payload: `CicdRunUpdate`；广播到所有窗口，各窗口按仓库根刷新 CI 徽标与运行详情。
    pub const CICD_RUN_UPDATED: &str = "cicd_run_updated";

    /// CI/CD 产物下载进度。详见 `docs/events.md` §2.24。
    ///
    /// payload: `CicdDownloadProgress`；只发给发起下载的窗口。
    pub const CICD_DOWNLOAD_PROGRESS: &str = "cicd_download_progress";

    /// 某个对话的子代理分支变了（建 / 删 / 合并 / 应用 / 子代理归还时提交）。详见 `docs/events.md` §2.25。
    ///
    /// payload: `SandboxBranchesChangedPayload { thread_id }`；广播到所有窗口，分支卡片重拉列表。
    pub const SANDBOX_BRANCHES_CHANGED: &str = "sandbox_branches_changed";

    /// 岛形态下用户从系统入口又点了一次应用（任务栏固定图标 / Dock / 托盘左键）。
    /// 详见 `docs/events.md` §2.26。
    ///
    /// 无 payload；宿主已把小球拉到前台，前端据此展开胶囊。只 `emit_to` 主窗口。
    pub const ISLAND_REVEAL_REQUESTED: &str = "island_reveal_requested";

    /// 主窗口收到系统关闭请求（任务栏「关闭窗口」/ Alt+F4）且关闭行为为「询问」。
    /// 无 payload；宿主已把主窗口拉到前台，前端弹关闭确认框。详见 `docs/events.md` §2.28。
    pub const MAIN_CLOSE_REQUESTED: &str = "main_close_requested";

    /// 托盘菜单「退出」：先问前端有没有未保存的文件。详见 `docs/events.md` §2.28.1。
    ///
    /// payload: 请求号（u32）；只 `emit_to` 主窗口，前端用 `window_tray_exit_respond` 回话。
    pub const TRAY_EXIT_REQUESTED: &str = "tray_exit_requested";

    /// 某个对话有待投递的跨对话消息（新消息入队，或认领被释放）。详见 `docs/events.md` §2.27。
    ///
    /// payload: `PeerInboxChangedPayload { thread_id }`；广播到所有窗口，由 Host 在认领时判定归哪个窗口投递。
    pub const PEER_INBOX_CHANGED: &str = "peer_inbox_changed";

    /// Agent 新建了一条对话（`conversation(action="create")`）。详见 `docs/events.md` §2.29。
    ///
    /// payload: `ConversationCreatedPayload { thread_id, from_thread_id, workspace_uuid, title, model_key, reasoning_effort }`。
    /// 全窗口广播，前端按角色分流；在发起对话所在栏开标签，不切走当前对话。
    pub const CONVERSATION_CREATED: &str = "conversation_created";

    /// 某个对话的会话级记忆（memory scope `thread`）有了增删改。详见 `docs/events.md` §2.30。
    ///
    /// payload: `ThreadMemoryChangedPayload { thread_id }`；全窗口广播，开着这条对话的「本对话记忆」入口重读。
    pub const THREAD_MEMORY_CHANGED: &str = "thread_memory_changed";
    /// 手机随行：有手机拿着有效二维码来配对，等本机用户确认（docs/手机随行配对方案.md §2）。
    /// payload: `MobilePairRequestPayload`（`mobile::events`）。
    pub const MOBILE_PAIR_REQUEST: &str = "mobile_pair_request";
    /// 手机随行：配对请求已了结（允许 / 拒绝 / 超时），确认框据此收起。
    /// payload: `MobilePairResolvedPayload`（`mobile::events`）。
    pub const MOBILE_PAIR_RESOLVED: &str = "mobile_pair_resolved";
    /// 手机随行：设备增删、改名或上下线。无 payload；前端重拉 `mobile_status`。
    pub const MOBILE_DEVICES_CHANGED: &str = "mobile_devices_changed";
    /// 手机随行：已鉴权的手机发来一条业务帧，由前端执行后 `mobile_ack` 回执；payload: `MobileInboundPayload`。
    pub const MOBILE_INBOUND: &str = "mobile_inbound";
    /// 手机上填的密钥类卡片已由宿主写入（§6.22），前端只提交确认标记；payload: `MobileSecretResolvedPayload`（不含值）。
    pub const MOBILE_SECRET_RESOLVED: &str = "mobile_secret_resolved";
    /// 手机确认了一张同事卡（同事三线接口 §6），前端照桌面链路执行后 `mobile_colleague_settle`；payload: `MobileColleagueConfirmedPayload`。
    pub const MOBILE_COLLEAGUE_CONFIRMED: &str = "mobile_colleague_confirmed";
    /// 手机随行：中转控制连接状态变化（disabled / connecting / online / backoff / revoked / error）。
    /// 冷启动补读用 `mobile_relay_state_get`（`docs/events.md` §2.31、§5.3）；payload: `MobileRelayStatePayload`。
    pub const MOBILE_RELAY_STATE: &str = "mobile_relay_state";
    /// 本地 MCP：某个服务器的运行状态变了（启动 / 就绪 / 退避 / 故障 / 停止）。详见 `docs/events.md` §2.32。
    ///
    /// payload: `McpServerStatusPayload`（`mcp::types`）。
    pub const MCP_SERVER_STATUS: &str = "mcp_server_status";
    /// 本地 MCP：工具目录有新增 / 变更 / 删除（`tools/list` 同步后）。
    ///
    /// payload: `McpCatalogChangedPayload`（`mcp::types`）。
    pub const MCP_CATALOG_CHANGED: &str = "mcp_catalog_changed";
    /// 本地 MCP：企业策略已更新。
    ///
    /// payload: `McpPolicyChangedPayload`（`mcp::types`）。
    pub const MCP_POLICY_CHANGED: &str = "mcp_policy_changed";
    /// 主从对话关系有变（建立、改挂、解除、升主、排序、对话删除或改归属项目）。详见 `docs/events.md` §2.33。
    ///
    /// payload: `ThreadLinkChangedPayload { master_thread_ids }`（`thread_link::types`）；全窗口广播，左栏重拉 `thread_link_list`。
    pub const THREAD_LINK_CHANGED: &str = "thread_link_changed";
    /// 主对话问题表有变（记录、回答、作废、结算、对话删除级联）。详见 `docs/events.md` §2.35。
    ///
    /// payload: `ThreadQuestionChangedPayload { master_thread_id, question_ids, pending_count }`（`thread_question::types`）；全窗口广播。
    pub const THREAD_QUESTION_CHANGED: &str = "thread_question_changed";
    /// 有回答等着回传到这条对话。详见 `docs/events.md` §2.36。
    ///
    /// payload: `ThreadQuestionInboxChangedPayload { thread_id }`；负责该对话的窗口随后 `thread_question_claim`。
    pub const THREAD_QUESTION_INBOX_CHANGED: &str = "thread_question_inbox_changed";
    /// 任务（issue）有增改或派生状态变了。详见 `docs/events.md` §2.38。
    ///
    /// payload: `IssueChangedPayload { issue_id }`；全窗口广播，任务列表与收件箱重读。
    pub const ISSUE_CHANGED: &str = "issue_changed";
    /// 某个对话有待投递的任务消息。详见 `docs/events.md` §2.39。
    ///
    /// payload: `IssueDeliveryChangedPayload { thread_id }`；全窗口广播，由认领决定谁来投。
    pub const ISSUE_DELIVERY_CHANGED: &str = "issue_delivery_changed";
    /// 任务双向同步的状态变了（出站发送 / 失败、拉取结果、冲突提示）。详见 `docs/events.md` §2.43。
    ///
    /// payload: `IssueSyncChangedPayload { platform }`；全窗口广播，设置页与收件箱重读。
    pub const ISSUE_SYNC_CHANGED: &str = "issue_sync_changed";
    /// 待接入列表有变化（入列、研判、接入 / 拒绝、回复结算）。详见 `docs/events.md` §2.44。
    ///
    /// payload: `IssueIntakeChangedPayload { intake_id }`；全窗口广播，待接入列表重读。
    pub const ISSUE_INTAKE_CHANGED: &str = "issue_intake_changed";
    /// 某个对话的红色错误条被写入或清掉。详见 `docs/events.md` §2.37。
    ///
    /// payload: `ThreadErrorNoticeChangedPayload { thread_id }`；全窗口广播。
    pub const THREAD_ERROR_NOTICE_CHANGED: &str = "thread_error_notice_changed";
    /// 统一同步：某个域在本机落地了新版本（skill_catalog / notifications）。详见 `docs/events.md` §2.40。
    ///
    /// payload: `SyncDomainUpdatedPayload`（`sync::types`）。
    pub const SYNC_DOMAIN_UPDATED: &str = "sync_domain_updated";

    /// 监听中的项目目录有了变化（去抖合并后的一批）。详见 `docs/events.md` §2.46。
    ///
    /// payload: `FsWatchChangedPayload`（`fs_watch::types`）；只发给登记该根的窗口。
    pub const FS_WATCH_CHANGED: &str = "fs_watch_changed";
    pub use super::lid_awake_events::*; // 合盖继续工作（mac 分支专属，保护清单 §47），见该子模块。
    pub use super::{auth_events::*, settings_events::*}; // 登录会话、Agent 偏好事件，见各子模块。
    pub use super::{cli_events::*, issue_ext_events::*, team_events::*, voice_events::*}; // CLI、外部任务平台、团队、听写事件。
    pub use super::{collab_events::*, plugin_window_events::*}; // 协作收件箱、插件独立窗口事件。
    pub use super::{skill_install_events::*, theme_events::*}; // Skill 安装、用户主题事件。
    pub use super::{transfer_events::*, ui_pref_events::*}; // 文件传输与下载进度、UI 偏好（支10b）事件。

    /// codegen 枚举源。新增常量时**必须**同步加入此数组，否则不会被生成到
    /// TS / Python，且下方测试不覆盖该常量的格式校验。
    pub const ALL: &[(&str, &str)] = &[
        ("AGENT_STREAM", AGENT_STREAM),
        ("SIDECAR_READY", SIDECAR_READY),
        ("SIDECAR_FAILED", SIDECAR_FAILED),
        ("SIDECAR_RESTARTING", SIDECAR_RESTARTING),
        ("BROWSER_TAB_NAVIGATED", BROWSER_TAB_NAVIGATED),
        ("BROWSER_TAB_OPEN_REQUESTED", BROWSER_TAB_OPEN_REQUESTED),
        ("BROWSER_TAB_DOWNLOADED", BROWSER_TAB_DOWNLOADED),
        ("BROWSER_TAB_TITLE_CHANGED", BROWSER_TAB_TITLE_CHANGED),
        ("BROWSER_TOOL_OPEN_REQUESTED", BROWSER_TOOL_OPEN_REQUESTED),
        ("BROWSER_TOOL_CLOSE_REQUESTED", BROWSER_TOOL_CLOSE_REQUESTED),
        ("BROWSER_HISTORY_MENU_PICK", BROWSER_HISTORY_MENU_PICK),
        ("BROWSER_HISTORY_CLEARED", BROWSER_HISTORY_CLEARED),
        ("SYSTEM_THEME_CHANGED", SYSTEM_THEME_CHANGED),
        (
            "BROWSER_TAB_LOGIN_FORM_DETECTED",
            BROWSER_TAB_LOGIN_FORM_DETECTED,
        ),
        ("SSH_CONNECTION_STATE", SSH_CONNECTION_STATE),
        ("FILE_TRANSFER_PROGRESS", FILE_TRANSFER_PROGRESS),
        ("CLOUD_OPEN_PROGRESS", CLOUD_OPEN_PROGRESS),
        ("VOICE_INPUT_EVENT", VOICE_INPUT_EVENT),
        ("TASK_DUE", TASK_DUE),
        ("TASK_RUN_CHANGED", TASK_RUN_CHANGED),
        ("SKILLS_REGISTRY_CHANGED", SKILLS_REGISTRY_CHANGED),
        ("SKILL_INSTALL_PROGRESS", SKILL_INSTALL_PROGRESS),
        ("PLUGIN_WORKSPACE_ACTION", PLUGIN_WORKSPACE_ACTION),
        ("CHANNEL_THREAD_CHANGED", CHANNEL_THREAD_CHANGED),
        ("CHANNEL_DELIVERY_NOTICE", CHANNEL_DELIVERY_NOTICE),
        ("THREAD_FORKED", THREAD_FORKED),
        (
            "DESKTOP_NOTIFICATION_ACTIVATED",
            DESKTOP_NOTIFICATION_ACTIVATED,
        ),
        ("ACCOUNT_SCOPE_CHANGED", ACCOUNT_SCOPE_CHANGED),
        ("WINDOW_THREAD_OWNERS_CHANGED", WINDOW_THREAD_OWNERS_CHANGED),
        ("WINDOW_FOCUS_THREAD", WINDOW_FOCUS_THREAD),
        ("WORKSPACE_ORDER_CHANGED", WORKSPACE_ORDER_CHANGED),
        ("FOCUS_CHANGE", FOCUS_CHANGE),
        ("FOCUS_WATCH_STOPPED", FOCUS_WATCH_STOPPED),
        ("FOCUS_TERMINAL_TRIGGER", FOCUS_TERMINAL_TRIGGER),
        ("FOCUS_REMOTE_INBOUND", FOCUS_REMOTE_INBOUND),
        ("FOCUS_FILE_EVENT", FOCUS_FILE_EVENT),
        ("APP_OPEN_REQUESTED", APP_OPEN_REQUESTED),
        ("GIT_REPO_CHANGED", GIT_REPO_CHANGED),
        ("CICD_RUN_UPDATED", CICD_RUN_UPDATED),
        ("CICD_DOWNLOAD_PROGRESS", CICD_DOWNLOAD_PROGRESS),
        ("SANDBOX_BRANCHES_CHANGED", SANDBOX_BRANCHES_CHANGED),
        ("ISLAND_REVEAL_REQUESTED", ISLAND_REVEAL_REQUESTED),
        ("MAIN_CLOSE_REQUESTED", MAIN_CLOSE_REQUESTED),
        ("TRAY_EXIT_REQUESTED", TRAY_EXIT_REQUESTED),
        ("PEER_INBOX_CHANGED", PEER_INBOX_CHANGED),
        ("CONVERSATION_CREATED", CONVERSATION_CREATED),
        ("THREAD_MEMORY_CHANGED", THREAD_MEMORY_CHANGED),
        ("MOBILE_PAIR_REQUEST", MOBILE_PAIR_REQUEST),
        ("MOBILE_PAIR_RESOLVED", MOBILE_PAIR_RESOLVED),
        ("MOBILE_DEVICES_CHANGED", MOBILE_DEVICES_CHANGED),
        ("MOBILE_INBOUND", MOBILE_INBOUND),
        ("MOBILE_SECRET_RESOLVED", MOBILE_SECRET_RESOLVED),
        ("MOBILE_RELAY_STATE", MOBILE_RELAY_STATE),
        ("MCP_SERVER_STATUS", MCP_SERVER_STATUS),
        ("MCP_CATALOG_CHANGED", MCP_CATALOG_CHANGED),
        ("MCP_POLICY_CHANGED", MCP_POLICY_CHANGED),
        ("THREAD_LINK_CHANGED", THREAD_LINK_CHANGED),
        ("PLUGIN_WINDOW_CHANGED", PLUGIN_WINDOW_CHANGED),
        ("THREAD_QUESTION_CHANGED", THREAD_QUESTION_CHANGED),
        (
            "THREAD_QUESTION_INBOX_CHANGED",
            THREAD_QUESTION_INBOX_CHANGED,
        ),
        ("THREAD_ERROR_NOTICE_CHANGED", THREAD_ERROR_NOTICE_CHANGED),
        ("ISSUE_CHANGED", ISSUE_CHANGED),
        ("ISSUE_DELIVERY_CHANGED", ISSUE_DELIVERY_CHANGED),
        ("ISSUE_SYNC_CHANGED", ISSUE_SYNC_CHANGED),
        ("ISSUE_INTAKE_CHANGED", ISSUE_INTAKE_CHANGED),
        ("SYNC_DOMAIN_UPDATED", SYNC_DOMAIN_UPDATED),
        ("FS_WATCH_CHANGED", FS_WATCH_CHANGED),
        ("LID_AWAKE_STATUS_CHANGED", LID_AWAKE_STATUS_CHANGED),
        ("PLUGIN_SURFACE_MESSAGE", PLUGIN_SURFACE_MESSAGE),
        ("PLUGIN_WINDOW_WEB_NAVIGATED", PLUGIN_WINDOW_WEB_NAVIGATED),
        ("INBOX_CHANGED", INBOX_CHANGED),
        ("MOBILE_COLLEAGUE_CONFIRMED", MOBILE_COLLEAGUE_CONFIRMED),
    ];
}

/// Sidecar agent SSE 中间事件名中需跨三端复用的子集。
pub mod agent_sse_events {
    /// Task Builder 图操作/测试运行 RPC 请求。
    pub const TASK_GRAPH_OP: &str = "task_graph_op";
    /// Skill 安装 commit 的独立风险确认卡类别。
    pub const SKILL_INSTALL_APPROVAL: &str = "skill_install";
    /// Skill 渐进加载的结构化跨请求运行时状态。
    pub const SKILL_RUNTIME_STATE: &str = "skill_runtime_state";
    /// 后台压缩任务已启动（非阻断式上下文压缩设计 §5.3）。
    pub const COMPACT_BACKGROUND_STARTED: &str = "compact_background_started";
    /// 后台压缩结果已在轮内换入。
    pub const COMPACT_APPLIED: &str = "compact_applied";
    /// 后台压缩结果被丢弃（校验失败 / 取消 / 摘要失败）。
    pub const COMPACT_DISCARDED: &str = "compact_discarded";

    pub const ALL: &[(&str, &str)] = &[
        ("TASK_GRAPH_OP", TASK_GRAPH_OP),
        ("SKILL_INSTALL_APPROVAL", SKILL_INSTALL_APPROVAL),
        ("SKILL_RUNTIME_STATE", SKILL_RUNTIME_STATE),
        ("COMPACT_BACKGROUND_STARTED", COMPACT_BACKGROUND_STARTED),
        ("COMPACT_APPLIED", COMPACT_APPLIED),
        ("COMPACT_DISCARDED", COMPACT_DISCARDED),
    ];
}

/// 后台送达表（`/workers/*`）里的任务 kind。`compaction` 的结果由前端改写历史，不唤醒新一轮
/// （非阻断式上下文压缩设计 §5.2）。`sleep` 是 Agent 挂的定时唤醒（`sleep` 工具）。
pub mod worker_kinds {
    pub const SUBAGENT: &str = "subagent";
    pub const TERMINAL: &str = "terminal";
    pub const QUESTION: &str = "question";
    pub const CI: &str = "ci";
    pub const COMPACTION: &str = "compaction";
    pub const SLEEP: &str = "sleep";

    pub const ALL: &[(&str, &str)] = &[
        ("SUBAGENT", SUBAGENT),
        ("TERMINAL", TERMINAL),
        ("QUESTION", QUESTION),
        ("CI", CI),
        ("COMPACTION", COMPACTION),
        ("SLEEP", SLEEP),
    ];
}

/// 前端内部事件名。前端 `emit` + `listen`，宿主 / sidecar 不感知。
///
/// 收入 Rust 真相源是为了由 codegen 统一生成 Python / TS 常量，
/// 让 sidecar 侧能据此做反向约束（"不应 emit 到这些事件名"）。
pub mod ui_events {
    /// 登录 token 更新广播。详见 `docs/events.md` §3.1。
    pub const AUTH_TOKEN_UPDATED: &str = "auth_token_updated";

    /// 登出 / 登录态失效广播。详见 `docs/events.md` §3.2。
    pub const AUTH_LOGOUT: &str = "auth_logout";

    /// 技能集合变更广播。详见 `docs/events.md` §3.3。
    pub const SKILLS_CHANGED: &str = "skills_changed";

    /// 请求主窗口打开设置页指定 tab。详见 `docs/events.md` §3.4。
    pub const OPEN_SETTINGS: &str = "open_settings";

    /// codegen 枚举源。规则同 `events::ALL`。
    pub const ALL: &[(&str, &str)] = &[
        ("AUTH_TOKEN_UPDATED", AUTH_TOKEN_UPDATED),
        ("AUTH_LOGOUT", AUTH_LOGOUT),
        ("SKILLS_CHANGED", SKILLS_CHANGED),
        ("OPEN_SETTINGS", OPEN_SETTINGS),
    ];
}

pub mod auth_events; // 登录会话事件，自带 ALL，codegen 并入 events。
pub mod browser_acting_events; // Agent 操作用户标签的指示条事件，codegen 并入 events。
pub mod browser_login_status; // browser `login` 的结果状态，codegen 只生成 Python。
pub mod cli_events; // 本地 CLI 登记与推荐目录登录事件，自带 ALL，codegen 并入 events。
mod collab_events;
mod lid_awake_events; // 合盖继续工作（mac 分支专属），常量在上方 events::ALL 里登记。
pub mod issue_ext_events; // 外部任务平台事件，自带 ALL，codegen 并入 events。
pub mod plugin_window_events; // 插件窗口事件；中继两条自带 RELAY_ALL，codegen 并入 events。
pub mod routes;
pub mod screenshot_events; // 输入框截图事件，自带 ALL，codegen 并入 events。
pub mod settings_events; // Agent 偏好写后通知，自带 ALL，codegen 并入 events。
pub mod shell_outcome;
mod skill_install_events;
pub mod team_events; // 办公室与团队事件，自带 ALL，codegen 并入 events。
pub mod theme_events; // 用户主题事件，自带 ALL，codegen 并入 events。
pub mod thread_events;
pub mod tool_result_frame;
mod transfer_events;
pub mod ui_pref_events; // UI 偏好的宿主侧变更，自带 ALL，codegen 并入 events。
mod voice_events;
pub mod windows;

#[cfg(test)]
mod tests {
    use super::*;

    /// 常量字符串不容许在别处再手写一份。此测试抓两类回归：1. 常量意外被改名但忘记同步；
    /// 2. 事件名 / label 格式被意外改成不合法字符（只允许 `a-z0-9_-`）。
    #[test]
    fn event_and_window_names_are_snake_or_kebab_case() {
        for &(name, value) in events::ALL.iter().chain(ui_events::ALL.iter()) {
            assert!(
                value.chars().all(|c| c.is_ascii_lowercase() || c == '_'),
                "event {name} must be snake_case, got: {value}",
            );
        }

        for &(name, value) in windows::ALL {
            assert!(
                value
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c == '-' || c.is_ascii_digit()),
                "window label {name} must be kebab-case, got: {value}",
            );
        }

        for &(name, value) in routes::ALL {
            assert!(
                value.starts_with('/'),
                "route {name} must start with /, got: {value}"
            );
        }
    }
}
