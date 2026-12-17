//! 与宿主 `src-tauri/src/tui_bridge/protocol.rs` 对齐的线上常量。改名两边一起改。

/// 桥文件格式版本（`tui-bridge.json` 的 `version`）；与宿主 `BRIDGE_FILE_VERSION` 一致才连。
/// 不是线上协议版本（见 [`PROTOCOL_VERSION`]）。
pub const BRIDGE_FILE_VERSION: u32 = 1;
/// 本客户端说的桥协议版本（语义化版本），`hello` 里作为 `client_protocol_version` 报给宿主；
/// 与宿主 `tui_bridge::protocol::PROTOCOL_VERSION` 同值，升版两边一起改。
pub const PROTOCOL_VERSION: &str = "1.7.0";
/// 宿主数据根下的桥文件名。
pub const BRIDGE_FILE: &str = "tui-bridge.json";

pub mod methods {
    pub const HELLO: &str = "hello";
    pub const AUTH_STATUS: &str = "auth.status";
    // 登录、选企业、退出登录只有团队版用（StablEdge Me 没有账号）。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const AUTH_LOGIN: &str = "auth.login";
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const AUTH_SELECT_COMPANY: &str = "auth.select_company";
    /// 退出登录并删掉本机保存的凭据（1.3.0 起）：回 `{cleared: deleted|deferred|none}`。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const AUTH_LOGOUT: &str = "auth.logout";
    pub const THREADS_LIST: &str = "threads.list";
    pub const THREADS_CREATE: &str = "threads.create";
    pub const THREADS_MESSAGES: &str = "threads.messages";
    pub const WORKSPACES_LIST: &str = "workspaces.list";
    pub const WORKSPACES_OPEN: &str = "workspaces.open";
    pub const HOME_SET: &str = "home.set";
    pub const MODELS_LIST: &str = "models.list";
    pub const THREAD_MODEL_SET: &str = "thread.model.set";
    pub const TURN_SEND: &str = "turn.send";
    pub const TURN_APPROVE: &str = "turn.approve";
    pub const TURN_ANSWER: &str = "turn.answer";
    pub const TURN_ABORT: &str = "turn.abort";
    pub const CHANGES_LIST: &str = "changes.list";
    pub const CAPABILITIES_LIST: &str = "capabilities.list";
    /// 这条对话还没结束的 Complex 方案（没有为 `harness: null`）。
    pub const HARNESS_ACTIVE: &str = "harness.active";
    /// 放弃 Complex 方案，带上看到的修订号。
    pub const HARNESS_ABANDON: &str = "harness.abandon";
    // 专注（`docs/tui/专注-桥协议草案.md`「桥协议」）。
    pub const FOCUS_CAPABILITIES: &str = "focus.capabilities";
    pub const FOCUS_TERMINALS_LIST: &str = "focus.terminals.list";
    pub const FOCUS_PICK: &str = "focus.pick";
    pub const FOCUS_START: &str = "focus.start";
    pub const FOCUS_ADD: &str = "focus.add";
    pub const FOCUS_REMOVE: &str = "focus.remove";
    pub const FOCUS_UPDATE: &str = "focus.update";
    pub const FOCUS_STOP: &str = "focus.stop";
    pub const MOBILE_STATUS: &str = "mobile.status";
    pub const MOBILE_SET_ENABLED: &str = "mobile.set_enabled";
    pub const MOBILE_BETA_SET: &str = "mobile.beta_set";
    pub const MOBILE_PAIR_START: &str = "mobile.pair.start";
    pub const MOBILE_PAIR_CANCEL: &str = "mobile.pair.cancel";
    pub const MOBILE_DEVICES_REVOKE: &str = "mobile.devices.revoke";
    pub const MOBILE_PAIR_DECIDE: &str = "mobile.pair.decide";
    /// 手机三项设置（宿主 `tui_bridge/protocol_mobile.rs`）：中转开关 `{enabled}`（回 `mobile.status` 同形）、
    /// 安全公钥确认 `{request_id, allow}` → `{resolved}`、每台手机的安全档开关 `{device_id, allowed}`。
    pub const MOBILE_RELAY_SET: &str = "mobile.relay.set";
    pub const MOBILE_SAFETY_KEY_DECIDE: &str = "mobile.safety_key.decide";
    pub const MOBILE_DEVICES_SAFETY_SET: &str = "mobile.devices.safety_set";
    /// 沙箱状态（方案 C）：默认只读宿主缓存；`refresh: true` 真探一次（桥上最多 30 秒）。
    pub const SANDBOX_STATUS: &str = "sandbox.status";
    /// 让纯终端宿主 `stabledge-host` 收尾退出；图形版宿主回 [`super::codes::UNSUPPORTED`]。
    pub const HOST_SHUTDOWN: &str = "host.shutdown";
    // 纯终端授权（1.4.0 起，对齐稿 v2 §9.5）：宿主在 `hello.host.capabilities` 里列出对应能力才调。
    pub const PLUGIN_OAUTH_STATUS: &str = "plugin.oauth.status";
    pub const PLUGIN_OAUTH_BEGIN: &str = "plugin.oauth.begin";
    pub const PLUGIN_OAUTH_COMPLETE_MANUAL: &str = "plugin.oauth.complete_manual";
    pub const PLUGIN_OAUTH_CANCEL: &str = "plugin.oauth.cancel";
    pub const PLUGIN_OAUTH_CLIENT_SECRET_SET: &str = "plugin.oauth.client_secret.set";
    pub const MCP_OAUTH_BEGIN: &str = "mcp.oauth.begin";
    pub const MCP_OAUTH_COMPLETE_MANUAL: &str = "mcp.oauth.complete_manual";
    pub const MCP_OAUTH_CANCEL: &str = "mcp.oauth.cancel";
    pub const FORGE_OAUTH_START: &str = "forge.oauth.start";
    pub const FORGE_OAUTH_CANCEL: &str = "forge.oauth.cancel";
    pub const CLI_LOGIN_START: &str = "cli.login.start";
    pub const CLI_LOGIN_CANCEL: &str = "cli.login.cancel";
    // 只读设置与诊断（宿主 `tui_bridge/protocol_settings.rs`）：宿主在 `hello.host.capabilities` 里列出才调。
    /// 上一次退出的情况：`{previous: {kind, reason, at, version} | null, abnormal, incidents}`。
    pub const DIAG_LAST_EXIT: &str = "diag.last_exit";
    /// 在宿主本机写一个日志包：`{dir?}` → `{path, files, total_bytes, truncated}`。
    pub const DIAG_LOG_BUNDLE: &str = "diag.log_bundle";
    /// 安全相关设置的只读快照（`{thread_id?}`）。
    pub const SETTINGS_SAFETY: &str = "settings.safety";
}

/// 客户端要特别处理的错误码（宿主 `protocol::codes`）。
pub mod codes {
    /// 登录冷却中：只有团队版有登录（StablEdge Me 不编）。
    #[cfg(not(feature = "me"))]
    pub const LOGIN_THROTTLED: &str = "TUI_BRIDGE_LOGIN_THROTTLED";
    /// 宿主不认识这个方法（宿主比客户端旧）：当作这项功能不可用。
    pub const UNKNOWN_METHOD: &str = "TUI_BRIDGE_UNKNOWN_METHOD";
    /// 强制更新生效，宿主不再接新的一轮。
    pub const UPDATE_REQUIRED: &str = "TUI_BRIDGE_UPDATE_REQUIRED";
    /// 本客户端的协议主版本太旧，宿主拒了握手。
    pub const PROTOCOL_TOO_OLD: &str = "TUI_BRIDGE_PROTOCOL_TOO_OLD";
    /// 本客户端的协议主版本比宿主新，宿主拒了握手。
    pub const PROTOCOL_TOO_NEW: &str = "TUI_BRIDGE_PROTOCOL_TOO_NEW";
    /// 第一条不是 `hello` 或令牌不对：宿主回完就断开（GUI 壳转发器据此重读桥文件、重试一次）。
    pub const UNAUTHORIZED: &str = "TUI_BRIDGE_UNAUTHORIZED";
    /// 这种模式终端版发不了（任务 / 办公室 / 专注），文字放回输入框。
    pub const MODE_UNSUPPORTED: &str = "TUI_BRIDGE_MODE_UNSUPPORTED";
    /// Complex 方案的修订号过期（图形版或另一个终端先动了它）：提示后重新 `harness.active`。
    pub const HARNESS_STALE: &str = "TUI_BRIDGE_HARNESS_STALE";
    /// 要找的东西不在了（放弃时方案已没了）。
    pub const NOT_FOUND: &str = "TUI_BRIDGE_NOT_FOUND";
    /// 这条对话已经在专注（含图形版在专注）。
    pub const FOCUS_ACTIVE: &str = "TUI_BRIDGE_FOCUS_ACTIVE";
    /// 目标数超过上限。
    pub const FOCUS_LIMIT: &str = "TUI_BRIDGE_FOCUS_LIMIT";
    pub const FOCUS_TARGET_UNAVAILABLE: &str = "TUI_BRIDGE_FOCUS_TARGET_UNAVAILABLE";
    pub const FOCUS_PICKER_UNAVAILABLE: &str = "TUI_BRIDGE_FOCUS_PICKER_UNAVAILABLE";
    pub const FOCUS_PICK_BUSY: &str = "TUI_BRIDGE_FOCUS_PICK_BUSY";
    pub const FOCUS_NOT_ACTIVE: &str = "TUI_BRIDGE_FOCUS_NOT_ACTIVE";
    /// 这条对话正在别处跑一轮（另一个终端窗口、图形版、手机）：没发出，文字放回输入框。
    pub const TURN_BUSY: &str = "TUI_BRIDGE_TURN_BUSY";
    /// 这个宿主没有这项能力（带 `message_key: tui:bridge.unsupported`）：当场报错，不重试。
    pub const UNSUPPORTED: &str = "TUI_BRIDGE_UNSUPPORTED";
    /// 粘回来的地址不是这次授权的回调（host / port / path 对不上、state 不对）：留在粘贴框里改。
    pub const OAUTH_MANUAL_INVALID: &str = "TUI_BRIDGE_OAUTH_MANUAL_INVALID";
    /// 这次授权已经不在了（超时、取消、宿主重启）。
    pub const OAUTH_FLOW_NOT_FOUND: &str = "TUI_BRIDGE_OAUTH_FLOW_NOT_FOUND";
    /// `diag.log_bundle` / `stabledge-host --log-bundle` 的目录不是已存在的目录。
    pub const DIAG_DIR_INVALID: &str = "TUI_BRIDGE_DIAG_DIR_INVALID";
}

pub mod events {
    pub const STREAM: &str = "stream";
    pub const TURN_END: &str = "turn_end";
    /// 更新策略变了（`data` 同 `hello` 的 `update`）。
    pub const UPDATE_POLICY: &str = "update_policy";
    /// 图形版改了界面语言（`data.ui_locale`，同 `hello` 的 `ui_locale`）。
    pub const UI_LOCALE_CHANGED: &str = "ui_locale_changed";
    /// 专注状态有任何变化（`data` 是 `FocusStatus`）。
    pub const FOCUS_STATUS: &str = "focus_status";
    /// runner 自己发起了一轮；随后照常推这一轮的 `stream` / `turn_end`。
    pub const FOCUS_TURN_STARTED: &str = "focus_turn_started";
    pub const FOCUS_STOPPED: &str = "focus_stopped";
    /// 手机连接状态变了（`data` 同 `mobile.status`）。
    pub const MOBILE_STATUS: &str = "mobile_status";
    /// 有手机请求配对：`{request_id, name, model, os, address, via, expires_at}`（毫秒）。
    pub const MOBILE_PAIR_REQUEST: &str = "mobile_pair_request";
    /// 配对请求了结：`{request_id, outcome, device_id}`。
    pub const MOBILE_PAIR_RESOLVED: &str = "mobile_pair_resolved";
    /// 手机请求登记安全公钥：`{request_id, device_id, device_name, model, fingerprint, expires_at}`（毫秒）。
    pub const MOBILE_SAFETY_KEY_REQUEST: &str = "mobile_safety_key_request";
    /// 安全公钥请求了结：`{request_id, outcome: accepted | rejected | timeout}`。
    pub const MOBILE_SAFETY_KEY_RESOLVED: &str = "mobile_safety_key_resolved";
    /// 对话在别处被改了：`{thread_id?, kinds}`（处理见 `crate::sync`）。
    pub const THREADS_CHANGED: &str = "threads_changed";
    /// 宿主的登录态变了（`data` 同 `auth.status`，处理见 `crate::auth_sync`）。
    pub const AUTH_CHANGED: &str = "auth_changed";
    /// 授权了结（只推给发起的连接）：`{flow_id, …id, ok, error_code?, message_key?, params?}`。
    pub const PLUGIN_OAUTH_COMPLETED: &str = "plugin.oauth.completed";
    pub const MCP_OAUTH_COMPLETED: &str = "mcp.oauth.completed";
    pub const FORGE_OAUTH_COMPLETED: &str = "forge.oauth.completed";
    pub const CLI_OAUTH_COMPLETED: &str = "cli.oauth.completed";
    /// 宿主现在能做的事变了：`data` 同 `hello.host.runtime_caps`（处理见 `protocol::host_info`）。
    pub const HOST_CAPABILITIES_CHANGED: &str = "host_capabilities_changed";
}

/// `hello` 应答与 `ui_locale_changed` 里的界面语言字段（宿主 `tui_bridge/locale.rs`）。
pub const UI_LOCALE_FIELD: &str = "ui_locale";

/// `stream` 推送里帧的 `type`（完整集合见 `docs/events.md` §2.1）。这里只列本客户端处理的，
/// 其余帧一律忽略。`docs/桥协议.md` 的帧表由 `scripts/gen-bridge-protocol-doc.mjs` 从这里生成。
pub mod frames {
    /// 正文增量：`content`，同一 `model_iteration_id` 的增量顺序拼接。
    pub const TOKEN: &str = "token";
    /// 思考增量：`content`、`model_iteration_id`。
    pub const THINKING: &str = "thinking";
    /// 开始调用工具：`tool`、`call_id`、`input`（JSON 串或对象）。
    pub const TOOL_START: &str = "tool_start";
    /// 工具结果：`tool`、`call_id`、`output`；`executed: false` 表示被拦下没有执行。
    pub const TOOL_RESULT: &str = "tool_result";
    /// 产出了文件：`file_name`、`title`、`stored_path` 等。
    pub const FILE_OUTPUT: &str = "file_output";
    /// 工具审批卡：`approval_id`、`tool_name`、`tool_input`、`turn_wide_allowed`；用 `turn.approve` 回答。
    pub const PERMISSION: &str = "tool_permission_request";
    /// Agent 提问卡：`question_id`、`questions`；用 `turn.answer` 回答。
    pub const QUESTION: &str = "ask_user_question";
    /// 待办清单整份刷新：`todos: [{content, status}]`。
    pub const TODO_UPDATE: &str = "todo_update";
    /// 计划模式出了方案：`plan`（`plan_id`、`title`、`summary`、`todos`、`assumptions`、`open_questions`、`status`…）；修改产出的新方案另带 `supersedes`（被替代的旧方案 id）。
    pub const PLAN_DONE: &str = "plan_done";
    /// 方案等用户确认（紧跟着就是 `done`）；用 `turn.send` 带 `plan_context` 执行或修改，见 §6.5。
    pub const AWAIT_USER_CONFIRM: &str = "await_user_confirm";
    /// 开始按确认的方案执行：`plan`（方案对象）。
    pub const PLAN_EXECUTE_STARTED: &str = "plan_execute_started";
    /// 方案里一个步骤变了：`todo`（按 `id` 合并），可能带 `plan_id`。
    pub const TODO_DELTA: &str = "todo_delta";
    /// 撤回某次迭代已发的正文（`scope: "attempt"` 时连工具调用一起）。
    pub const TOKEN_RETRACT: &str = "token_retract";
    /// 子代理开始：`worker_id`、`name`、`task`。
    pub const WORKER_SPAWNED: &str = "worker_spawned";
    /// 子代理结束：`worker_id`、`success`。
    pub const WORKER_DONE: &str = "worker_done";
    /// 这一轮出错：`message`（可能带 `code`）。
    pub const ERROR: &str = "error";
    /// 流结束；`reason: "aborted"` 表示被中止。一轮是否结束以 `turn_end` 为准。
    pub const DONE: &str = "done";
    /// Complex 方案定稿：`plan: {plan_id, title, todos: [{id, content, status}]}`、`revision`。
    pub const HARNESS_PLAN: &str = "harness_plan";
    /// Complex 检查点：`plan_id`、`revision`、`lifecycle`、`current_todo_id`、`current_execution_todos`、`resumable`。
    pub const HARNESS_CHECKPOINT: &str = "harness_checkpoint";
    /// 某一步的执行子任务整份刷新：`plan_id`、`parent_todo_id`、`todos: [{id, content, activeForm, status}]`。
    pub const EXECUTOR_TODO_UPDATE: &str = "executor_todo_update";
    /// 方案某一步换了状态：`todo_id` 或 `index`、`status`。
    pub const TODO_STATUS: &str = "todo_status";
    /// Complex 收尾总结：`plan_id`、`summary`（方案已走完）。
    pub const HARNESS_SUMMARY: &str = "harness_summary";
}

/// 审批范围（宿主 `turn.rs` 同名常量）。
pub mod scopes {
    pub const ONCE: &str = "once";
    pub const CATEGORY: &str = "category";
    pub const TURN: &str = "turn";
}

/// 账号与密钥入口（改密、密钥卡、个人令牌、改语言）。
pub mod account;
/// 纯终端数据找回与重置当前账号（方案 C 支5b）。
pub mod account_data;
/// 浏览器页签：密码保管箱、Agent 浏览器设置（支6b）。
pub mod browser;
/// 推荐 CLI 目录安装（支10b）：列表、计划、带 `plan_hash` 的安装。
pub mod cli_catalog;
/// 确认卡由宿主执行。
pub mod confirm;
/// 连接中心、渠道与插件管理（方案 C t1d）。
pub mod connect;
/// Office 文档与媒体（支2b）的方法、推送名。
pub mod doc;
/// 专注的线上结构（草案「桥协议」）。
pub mod focus;
/// 侧栏分组（桥 1.6.0）的方法、推送、能力与字段名。
pub mod folders;
/// 纯终端代码托管（支10b）：账号、导入、建仓、合并请求、CI。
pub mod forge;
/// 纯终端 git 面板与子代理分支（方案 C 支10a）。
pub mod git;
/// `hello` 里的能力清单和更新查询状态。
pub mod host_info;
/// 任务、问题表与派发白名单（支 7b）的方法、推送与字段名。
pub mod issues;
/// 能力管理面（方案 C t1c）的方法、推送与应答解析。
pub mod manage;
/// 记忆、本对话记忆、项目规则、沙箱联网（支8b）。
pub mod memory;
/// 回调方式、CLI 终端类登录在终端前台跑（支6b C6、C10）。
pub mod oauth_login;
/// 项目管理、已归档对话、全局搜索、SSH 主机（方案 C 支 9a）。
pub mod projects;
/// 敏感方法表（K-ZERO）：两端同一张，写完即清零。
pub mod secret_methods;
/// 账号服务：邀请码加入企业、本月额度、知识库只读浏览（支5a）。只有团队版有（me-strip [strip]）。
#[cfg(not(feature = "me"))]
pub mod services;
/// 终端改设置（方案 C N7–N12）的方法、字段与 `settings_changed` 推送。
pub mod settings_write;
/// 终端里能改的设置（支10b）：默认终端 shell、开机自启。
pub mod shell_autostart;
/// 存储与更新说明（支9b）的方法、参数与取值。
pub mod storage;
/// 任务同步、接单、密钥分组、对话定时的方法名（方案 C t1e）。
pub mod sync;
/// 任务档的改图推送。
pub mod task_draft;
/// 任务中心（`task.*`）的方法名与字段名。
pub mod tasks;
/// 办公室与团队（支3）。只有团队版有。
#[cfg(not(feature = "me"))]
pub mod team;
/// 对话管理：改名、删除、导出。
pub mod threads_manage;
/// 与图形版共用的界面偏好（「展开所有执行过程」）。
pub mod ui_prefs;
