//! TUI 桥的线上格式：一行一个 JSON。
//!
//! - 客户端 → 宿主：`{"id": 1, "method": "threads.list", "params": {...}}`
//! - 宿主 → 客户端（应答）：`{"id": 1, "result": ...}` 或 `{"id": 1, "error": {"code", "message"}}`
//! - 宿主 → 客户端（推送）：`{"event": "stream", "data": ...}`，不带 `id`
//!
//! 第一行必须是 `hello`，带上桥文件里的 `token`，否则连接直接断开。客户端（`tui/src/protocol.rs`）有一份同名常量，改名要两边一起改。
//!
//! 对外公开的协议文档是 `docs/桥协议.md`：其中的方法表、事件表、错误码表和版本行由 `scripts/gen-bridge-protocol-doc.mjs` 从本文件生成（`npm run check:bridge-doc` 核对），
//! 所以下面每个常量上的 `///` 注释就是文档里的说明；错误码注释里以「处理：」开头的一行进「客户端怎么处理」一栏。
//! 请求、应答 / 推送行与错误对象的类型和函数在 [`wire`]，这里原样再导出；手机随行设置的方法、事件与能力位在子模块 `protocol_mobile.rs`，同样再导出。

/// GUI 壳协议 v1（桥 1.8.0）：能力串 `app_shell.v1` 与 `turn.send.attachments` 的硬上限。
#[path = "protocol_attachments.rs"]
pub(super) mod attachments;
#[path = "protocol_caps.rs"]
pub(super) mod caps;
#[path = "protocol_mobile.rs"]
mod mobile;
/// 纯终端授权（桥 1.4.0）的方法、事件、错误码，在下面三个模块里整组再导出。
#[path = "protocol_oauth.rs"]
mod oauth;
#[path = "protocol_settings.rs"]
pub(super) mod settings;
mod wire;

// 各 `protocol_<名>.rs` 是一块功能（账号、确认卡、同事协作、投递环、git、子代理分支、任务与问题表、任务人工审核…）的协议，同样进桥协议文档的生成。
pub(super) use super::protocol_account as account;
pub(super) use super::protocol_account_data as account_data;
/// 密码保管箱与 Agent 浏览器设置（C9）的方法名、错误码、能力串。
pub(super) use super::protocol_browser as browser;
/// 纯终端推荐 CLI 目录安装（支10b）：列表、计划（带 `plan_hash`）、安装（见 `protocol_cli_catalog.rs`）。
pub(super) use super::protocol_cli_catalog as cli_catalog;
pub(super) use super::protocol_collab as collab;
pub(super) use super::protocol_confirm as confirm;
pub(super) use super::protocol_connect as connect;
pub(super) use super::protocol_delivery as delivery;
/// 纯终端代码托管（支10b）：账号、导入、建仓、合并请求、CI（见 `protocol_forge.rs`）。
pub(super) use super::protocol_forge as forge;
pub(super) use super::protocol_git as git;
pub(super) use super::protocol_issues as issues;
pub(super) use super::protocol_manage as manage;
pub(super) use super::protocol_notify as notify;
/// 账号服务（邀请码、额度、知识库）：StablEdge Me 不编（登记点 `account_gate`）。
#[cfg(not(feature = "me"))]
pub(super) use super::protocol_services as services;
pub(super) use super::protocol_subagent as subagent;
pub(super) use super::protocol_sync as sync;
pub(super) use super::protocol_task as task;
pub(super) use super::protocol_task_draft as task_draft;
pub(super) use super::protocol_task_review as task_review;
pub(super) use mobile::{events as mobile_events, methods as mobile_methods, MOBILE_CAPABILITIES};
pub(super) use wire::{
    event_line, optional_str, reply_line, required_str, BridgeError, BridgeResult, Request,
};

/// 单行上限：一条消息正文加上 JSON 包装远到不了这么大，超过就当客户端坏了断开。
pub(super) const MAX_LINE_BYTES: usize = 4 * 1024 * 1024;

/// 桥协议版本（语义化版本）。加字段、加方法升次版本；删字段、改语义、改方法行为升主版本。与桥文件里的 `version`（桥文件格式版本，见 `super::BRIDGE_FILE_VERSION`）不是一回事。
pub(super) const PROTOCOL_VERSION: &str = "1.9.0";
/// 宿主还接受的最低客户端协议版本；只比主版本号（见 `version.rs`）。
pub(super) const MIN_CLIENT_PROTOCOL_VERSION: &str = "1.0.0";

/// 方法名。
pub(super) mod methods {
    pub use super::oauth::methods::*;
    /// 握手：带桥文件里的 `token`，可选 `client_protocol_version`；必须是第一条。应答的 `host` 是 `{capabilities, environment: {ssh, gui_session}}`（1.4.0 起）：列在 `capabilities` 里的才支持；另带与图形版共用的界面偏好快照 `ui_prefs: {expand_process_folds}`（1.6.0 起，老宿主没有按全关）。1.8.0 起可选 `client_info: {name, version}`（自制 GUI 壳报自己是谁，各截到 64 字节，只进宿主日志，不影响行为）。
    pub const HELLO: &str = "hello";
    /// 当前登录状态。已登录时带 `principal_kind`（`personal` / `enterprise`，1.9.0 起；个人账号的 `company_uuid` 是空串）。已登录时还带 `display_name`：显示用的人名，「真名 > 企业昵称 > 用户名」去空白后取第一个非空的（个人账号没有昵称），不会是空串；宿主刚恢复会话时先是用户名，后台补到真名、昵称后推一次 `auth_changed`。只用来显示，判断换没换人仍比 `username` 和 `company_uuid`；老宿主不带时客户端显示 `username`（Q-315）。
    pub const AUTH_STATUS: &str = "auth.status";
    /// 账号密码登录；多企业账号回 `needs_company`；一家企业都没有的账号直接以个人身份登录完（1.9.0 起，以前回 `TUI_BRIDGE_NO_COMPANY`）。
    pub const AUTH_LOGIN: &str = "auth.login";
    /// 多企业账号登录到一半时选企业。
    #[cfg_attr(feature = "me", allow(dead_code))] // 账号簇专用，StablEdge Me 不编（account_gate）
    pub const AUTH_SELECT_COMPANY: &str = "auth.select_company";
    /// 退出登录，删掉已存的会话；回 `{cleared}`（`deleted` / `deferred` / `none`），并马上广播 `auth_changed`。本来没登录时回 `none`、不报错。
    pub const AUTH_LOGOUT: &str = "auth.logout";
    /// 最近的对话。
    pub const THREADS_LIST: &str = "threads.list";
    /// 新建对话（可放进某个项目）。
    pub const THREADS_CREATE: &str = "threads.create";
    /// 一条对话的历史（精简后的段）；支3 起多带 `office`（这条对话是办公室）。
    pub const THREADS_MESSAGES: &str = "threads.messages";
    /// 已登记的项目：`{include_archived?}`，已归档的默认不列；每项是图形版的 `WorkspaceInfo`（含 `archived_at`、`availability`）。
    pub const WORKSPACES_LIST: &str = "workspaces.list";
    /// 登记一个本机目录为项目。
    pub const WORKSPACES_OPEN: &str = "workspaces.open";
    /// 设置项目主目录。
    pub const HOME_SET: &str = "home.set";
    /// 可用模型目录与对话当前的模型、思考强度。
    pub const MODELS_LIST: &str = "models.list";
    /// 给对话换模型（可顺带换思考强度）。
    pub const THREAD_MODEL_SET: &str = "thread.model.set";
    /// 发一句话，起一轮；之后推 `stream` 与 `turn_end`。应答的 `mode` 是这一轮实际用的模式；
    /// 这条对话正在专注时不看 `mode` 和附带参数、不做模式校验，应答 `mode` 为 `focus`。
    /// 这条对话正在别处跑一轮（另一个连接、专注 runner、图形版、手机）时回 `TUI_BRIDGE_TURN_BUSY`，什么都不写。
    /// 1.8.0 起可选 `attachments: [{path, name?, mime_type?}]`，只收图片（png / jpg / jpeg / gif / webp / bmp）：`path` 是本机绝对路径，
    /// 宿主只读不写；一轮最多 10 张、每张最大 20 MiB。校验不过时这一轮不发、什么都不写。
    /// 1.9.0 起（能力 `turn.unattended`）可选 `unattended: true` 与 `unattended_profile`（`read-only` / `workspace-write` / `full`）：
    /// 无人值守轮，档取请求档与 `settings.safety.cli_unattended_profile` 中更严的一个（不给按设置档），应答加 `unattended_profile`
    /// 回显生效档；审批由 sidecar 按档代答，硬例外照旧拦下。取值不对、或没给 `unattended: true` 却给了档回 `TUI_BRIDGE_BAD_REQUEST`。
    pub const TURN_SEND: &str = "turn.send";
    /// 回答工具审批卡。
    pub const TURN_APPROVE: &str = "turn.approve";
    /// 回答 Agent 提问卡。
    pub const TURN_ANSWER: &str = "turn.answer";
    /// 中止正在跑的一轮。
    pub const TURN_ABORT: &str = "turn.abort";
    /// 对话自上次「保留」以来改过的文件。
    pub const CHANGES_LIST: &str = "changes.list";
    /// 功力包、技能、插件、MCP、CLI 五类能力目录（只读）。
    pub const CAPABILITIES_LIST: &str = "capabilities.list";
    /// 专注能力重新探测一遍（同 `hello.focus`，不走 30 秒缓存）。
    pub const FOCUS_CAPABILITIES: &str = "focus.capabilities";
    /// 本机在跑的终端（可以盯的那些）。
    pub const FOCUS_TERMINALS_LIST: &str = "focus.terminals.list";
    /// 弹宿主选择小窗选屏幕和窗口（可带 `initial`）；小窗提交或取消后才回包。
    pub const FOCUS_PICK: &str = "focus.pick";
    /// 开始专注：工作要求加一组目标；之后宿主自己按变化发轮次。专注中的 `turn.send` 不做模式校验，应答 `mode` 为 `focus`。
    pub const FOCUS_START: &str = "focus.start";
    /// 给正在专注的对话加目标。
    pub const FOCUS_ADD: &str = "focus.add";
    /// 按 `watch_id` 去掉目标。
    pub const FOCUS_REMOVE: &str = "focus.remove";
    /// 改一个屏幕或窗口目标的屏蔽与裁切。
    pub const FOCUS_UPDATE: &str = "focus.update";
    /// 结束专注；没在专注时回 `{stopped: false}`。
    pub const FOCUS_STOP: &str = "focus.stop";
    /// 一条对话的专注状态（`FocusStatus`）；没在专注时 `active` 为 false。
    pub const FOCUS_STATUS: &str = "focus.status";
    /// 对话当前未完成的 Complex 方案（id、修订号、步骤、状态），没有为 `null`。
    pub const HARNESS_ACTIVE: &str = "harness.active";
    /// 放弃一份 Complex 方案（带修订号）；续跑走 `turn.send` 的 `harness_resume`。
    pub const HARNESS_ABANDON: &str = "harness.abandon";
    /// 让纯终端宿主 `stabledge-host` 体面退出：先回 `{stopping: true}`，再做退出清理（停 sidecar、删桥文件）后退出。终端版自检拉起的图形版宿主（`hello.self_check: true`，1.7.0 起）也接；其余图形版回 `TUI_BRIDGE_UNSUPPORTED`。
    pub const HOST_SHUTDOWN: &str = "host.shutdown";
}

/// 推送事件名。
pub(super) mod events {
    pub use super::oauth::events::*;
    /// 本连接发起的那一轮的一帧流式内容（`data.type` 区分帧类型），按 `stream_id` 归属。
    pub const STREAM: &str = "stream";
    /// 一轮结束：带错误（若有）和这一轮改过的文件；1.9.0 起（能力 `turn.outcome`）加 `outcome`
    /// （`completed` / `failed` / `aborted`）与 `code`（错误码或 `null`）。
    pub const TURN_END: &str = "turn_end";
    /// 更新策略变了：`data` 同 `hello` 的 `update`（`null`、`{force_update, latest_version, download_url, install_source?, channel?}`、`{check_failed: true, channel?}` 或 `{channel: "unavailable"}`），广播。
    pub const UPDATE_POLICY: &str = "update_policy";
    /// 专注会话有任何变化（丢失、增删、限速、每轮计数）：`data` 是 `FocusStatus`（广播）。
    pub const FOCUS_STATUS: &str = "focus_status";
    /// runner 自己发起了一轮：之后照常推这一轮的 `stream` / `turn_end`（只推给发起专注的连接）。
    pub const FOCUS_TURN_STARTED: &str = "focus_turn_started";
    /// 专注结束：`{thread_id, reason}`（广播）。
    pub const FOCUS_STOPPED: &str = "focus_stopped";
    /// 界面语言变了（图形版改语言、终端 `ui_locale.set`、换账号后重新算出的语言不同）：`data` 为 `{ui_locale}`（同 `hello` 的 `ui_locale`），广播；客户端随即换语言重绘。
    pub const UI_LOCALE_CHANGED: &str = "ui_locale_changed";
    /// 手机连上 / 断开、配对完成、设备增删、开关变化、中转状态变化：`data` 同 `mobile.status`，广播。
    pub const MOBILE_STATUS: &str = "mobile_status";
    /// 有手机请求配对、等本机确认：`{request_id, name, model, os, address, via, expires_at}`（`via` 为 `lan` / `relay`，`expires_at` 毫秒），广播。
    pub const MOBILE_PAIR_REQUEST: &str = "mobile_pair_request";
    /// 配对请求了结：`{request_id, outcome, device_id}`（`outcome` 为 `accepted` / `rejected` / `timeout` / `failed`），广播。
    pub const MOBILE_PAIR_RESOLVED: &str = "mobile_pair_resolved";
    /// 对话被别处（图形版、手机、渠道、别的终端、本连接自己）改了：`{thread_id?, kinds}`，`kinds` 取 `created` / `messages` / `model` / `title` / `deleted` / `turn_started` / `turn_ended`；不带正文，同一对话 300 毫秒内合并成一条，广播。`hello.threads_changed` 为 `true` 的宿主才推。
    pub const THREADS_CHANGED: &str = "threads_changed";
    /// 宿主的登录态变了（别的终端 `/login` 换了账号、图形版登录 / 登出、会话失效）：`data` 同 `auth.status`；宿主每 2 秒比一次「是否登录 + 用户名 + 企业」，变了才推，广播。`auth.logout` 做完马上推一次（含发起的连接），不等轮询。
    #[cfg_attr(feature = "me", allow(dead_code))] // 同上（auth_watch）
    pub const AUTH_CHANGED: &str = "auth_changed";
}

/// 桥自己的错误码；宿主命令返回的错误照搬它们自己的 code。
pub(super) mod codes {
    pub use super::oauth::codes::*;
    /// 第一条不是 `hello`，或 `token` 不对；宿主回完就断开。
    /// 处理：重新读桥文件（宿主可能重启换了令牌）再连。
    pub const UNAUTHORIZED: &str = "TUI_BRIDGE_UNAUTHORIZED";
    /// 请求不是合法 JSON、缺参数、参数不合法（含 `client_protocol_version` 解析不了）。
    /// 处理：客户端缺陷，按 `message` 修请求；不要原样重试。
    pub const BAD_REQUEST: &str = "TUI_BRIDGE_BAD_REQUEST";
    /// 宿主不认识这个方法（宿主比客户端旧）。
    /// 处理：当作这项功能不可用，界面上隐藏或置灰。
    pub const UNKNOWN_METHOD: &str = "TUI_BRIDGE_UNKNOWN_METHOD";
    /// 还没登录就发消息。
    /// 处理：引导用户登录（`auth.login`）后再发。
    pub const NOT_READY: &str = "TUI_BRIDGE_NOT_READY";
    /// 登录失败（账号或密码错、连不上服务器、服务端出错、Linux 上系统钥匙串没有或锁着等），`message` 是给用户看的一句话。
    /// 处理：把 `message` 原样给用户看，让用户改了再试。
    #[cfg_attr(feature = "me", allow(dead_code))] // 账号簇专用，StablEdge Me 不编
    pub const LOGIN_FAILED: &str = "TUI_BRIDGE_LOGIN_FAILED";
    /// 账号有企业但一家都不能选（企业或成员身份已停用）。1.9.0 起一家企业都没有的账号不再回它，而是以个人身份登录。宿主列了 `auth.join_company` 时这次登录在本连接上挂着，可以接着用邀请码加入（`auth.invite.lookup` / `auth.join_with_code`）。
    /// 处理：宿主列了 `auth.join_company` 就打开邀请码加入页，否则提示用户先在图形版完成企业加入。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const NO_COMPANY: &str = "TUI_BRIDGE_NO_COMPANY";
    /// 调 `auth.select_company` 时没有登录到一半的会话（本连接没先 `auth.login`，或已用掉）。
    /// 处理：重新 `auth.login`。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const NO_PENDING_LOGIN: &str = "TUI_BRIDGE_NO_PENDING_LOGIN";
    /// 没有可用的模型，或指定的模型不在可用清单里。
    /// 处理：重新 `models.list`，让用户从清单里选。
    pub const NO_MODEL: &str = "TUI_BRIDGE_NO_MODEL";
    /// 找不到对象（项目、目录），或读写项目登记失败。
    /// 处理：把 `message` 给用户看，刷新相应列表。
    pub const NOT_FOUND: &str = "TUI_BRIDGE_NOT_FOUND";
    /// 登录尝试太频繁；`error` 另带整数 `retry_after_seconds`。
    /// 处理：按 `retry_after_seconds` 倒计时，到 0 前不再发 `auth.login`。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const LOGIN_THROTTLED: &str = "TUI_BRIDGE_LOGIN_THROTTLED";
    /// 读写用户库（如对话记住的思考强度）失败。
    /// 处理：提示稍后再试；不影响已有对话。
    pub const STORAGE_FAILED: &str = "TUI_BRIDGE_STORAGE_FAILED";
    /// 强制更新生效，`turn.send` 不再接新的一轮。
    /// 处理：停止发消息，把 `message`（含版本与下载页）给用户看。
    pub const UPDATE_REQUIRED: &str = "TUI_BRIDGE_UPDATE_REQUIRED";
    /// 客户端协议主版本比宿主还接受的最低版本旧；宿主回完就断开。`error` 另带 `protocol_version`、`min_client_protocol_version`。
    /// 处理：提示用户升级客户端，不要自动重连。
    pub const PROTOCOL_TOO_OLD: &str = "TUI_BRIDGE_PROTOCOL_TOO_OLD";
    /// 客户端协议主版本比宿主新；宿主回完就断开。`error` 另带 `protocol_version`、`min_client_protocol_version`。
    /// 处理：提示用户升级 StablEdge，不要自动重连。
    pub const PROTOCOL_TOO_NEW: &str = "TUI_BRIDGE_PROTOCOL_TOO_NEW";
    /// 终端版不做的会话模式（办公室；专注走 `focus.*`），见 `tui_bridge/mode.rs`。
    /// 处理：把 `message` 给用户看，原文放回输入框；办公室对话在终端里只读。
    pub const MODE_UNSUPPORTED: &str = "TUI_BRIDGE_MODE_UNSUPPORTED";
    /// `focus.start` 时这条对话已经在专注，或图形版正在专注（两边互斥）。
    /// 处理：把 `message` 给用户看；已在专注就改用 `focus.add` / `focus.status`，图形版在专注就等那边结束再开。
    pub const FOCUS_ACTIVE: &str = "TUI_BRIDGE_FOCUS_ACTIVE";
    /// 终端数、屏幕与窗口数、屏蔽区域数或工作要求长度超过上限（上限见 `hello.focus`）。
    /// 处理：把 `message` 给用户看，让用户少选几项或缩短要求后再发；不要原样重试。
    pub const FOCUS_LIMIT: &str = "TUI_BRIDGE_FOCUS_LIMIT";
    /// 目标不在了（终端已关、窗口已关、显示器已拔），或不能盯（终端版自己的窗口）。
    /// 处理：把 `message` 给用户看，刷新终端列表或重新 `focus.pick` 后再选。
    pub const FOCUS_TARGET_UNAVAILABLE: &str = "TUI_BRIDGE_FOCUS_TARGET_UNAVAILABLE";
    /// 宿主弹不出选择小窗（无窗口环境、WebView 不可用等）。
    /// 处理：屏幕和窗口这次选不了，终端照常可选；把 `message` 给用户看，不要自动重试。
    pub const FOCUS_PICKER_UNAVAILABLE: &str = "TUI_BRIDGE_FOCUS_PICKER_UNAVAILABLE";
    /// 已经有一个选择小窗开着（同一时间只允许一个 `focus.pick`）。
    /// 处理：提示用户先在开着的小窗里选完或关掉它，再重新发起。
    pub const FOCUS_PICK_BUSY: &str = "TUI_BRIDGE_FOCUS_PICK_BUSY";
    /// `focus.add` / `focus.remove` / `focus.update` 时这条对话没在专注（可能已结束或断开）。
    /// 处理：按已结束处理，收起专注条；需要时重新 `focus.start`。
    pub const FOCUS_NOT_ACTIVE: &str = "TUI_BRIDGE_FOCUS_NOT_ACTIVE";
    /// `harness.abandon` 的修订号过期：别处（图形版、另一个终端）先改了这份方案。
    /// 处理：提示用户方案已变，重新 `harness.active` 刷新后再让用户决定。
    pub const HARNESS_STALE: &str = "TUI_BRIDGE_HARNESS_STALE";
    /// 查询或放弃 Complex 方案时 sidecar 出错（`message` 带 HTTP 状态码）。
    /// 处理：把 `message` 给用户看，稍后再试；不影响对话本身。
    pub const HARNESS_FAILED: &str = "TUI_BRIDGE_HARNESS_FAILED";
    /// 手机连接（Beta）没有开（`hello.mobile.available == false`），`mobile.*` 用不了（`mobile.beta_set` 除外）。
    /// 处理：`hello.mobile.beta_settable` 为真时给用户「开启」入口（`mobile.beta_set {enabled: true}`）；否则隐藏手机入口，要用先在图形版设置里打开。
    pub const MOBILE_UNAVAILABLE: &str = "TUI_BRIDGE_MOBILE_UNAVAILABLE";
    /// `turn.send` 时这条对话正在别处跑一轮（另一个终端连接、专注 runner、图形版、手机或渠道）；这一轮没有发出，也没写用户消息。
    /// 处理：把原文放回输入框，提示用户等那一轮结束（`threads_changed` 的 `turn_ended`）再发；不要自动重试。
    pub const TURN_BUSY: &str = "TUI_BRIDGE_TURN_BUSY";
    /// `auth.logout` 没做完：会话删不掉又不能延后（这时什么都没动，登录态不变），或删掉以后切回未登录状态时出错（会先推 `auth_changed`）。
    /// 处理：把 `message` 给用户看，按 `auth.status` / `auth_changed` 的登录态显示，让用户再试一次；不要自动重试。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const LOGOUT_FAILED: &str = "TUI_BRIDGE_LOGOUT_FAILED";
    /// 这个宿主不支持该方法：图形版收到 `host.shutdown` 或 `account.reset_data.*`（图形版在设置页里重置），或纯终端宿主收到要窗口 / 屏幕的请求（专注里的屏幕与窗口）。
    /// 处理：把 `message` 给用户看；图形版开着时让用户在图形版里退出，不要自动重试。
    pub const UNSUPPORTED: &str = "TUI_BRIDGE_UNSUPPORTED";
    /// `turn.send` 的 `attachments` 超过一轮的张数上限（1.8.0 起）；`error` 另带 `limit`。这一轮没有发出，也没写用户消息。
    /// 处理：把 `message` 给用户看，让用户去掉几张再发；不要原样重试。
    pub const TOO_MANY_ATTACHMENTS: &str = "TUI_BRIDGE_TOO_MANY_ATTACHMENTS";
    /// `turn.send` 的某张图超过单张大小上限（1.8.0 起）；`error` 另带 `path` 和 `limit`（字节）。这一轮没有发出，也没写用户消息。
    /// 处理：把 `message` 给用户看，让用户换一张小一点的图再发；不要原样重试。
    pub const ATTACHMENT_TOO_LARGE: &str = "TUI_BRIDGE_ATTACHMENT_TOO_LARGE";
}

#[cfg(test)]
#[path = "protocol_tests.rs"]
mod tests;
