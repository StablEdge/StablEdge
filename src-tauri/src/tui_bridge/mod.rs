//! TUI 桥：终端客户端 `stabledge-tui` 连宿主的唯一入口。
//!
//! # 为什么连宿主而不是连 sidecar
//!
//! 账号、凭据、配额、安全确认、沙箱都在宿主。TUI 只是把 Tauri 窗口换成终端，这些能力一样都不能少，所以终端和窗口走同一批宿主命令（`agent_send_message`、
//! `agent_submit_tool_approval` 等），只是入口从 IPC 换成了这里的回环 TCP。
//!
//! # 连接与认证
//!
//! 宿主启动时在 `127.0.0.1` 上随机端口监听，把端口、一次性 token 和 pid 写进
//! `<数据根>/tui-bridge.json`。客户端读这个文件连上来，第一行 `hello` 带 token。数据根本来就只有本人能读，token 不出这台机器、不进日志。
//!
//! 两个版本号不要混：桥文件里的 `version` 是桥文件格式版本（[`BRIDGE_FILE_VERSION`]，整数）；
//! 线上协议版本是 `hello` 应答里的 `protocol_version`（语义化版本，协商见 [`version`]）。对外公开的协议文档是 `docs/桥协议.md`。
//!
//! # 无窗口启动
//!
//! `agent-desktop --headless`：照常初始化宿主（sidecar、凭据、渠道都在），只是不显示主窗口。TUI 找不到在跑的宿主时自己拉起：同目录的纯终端宿主 `stabledge-host` 优先，其次图形版带 `--headless`（Linux 只拉纯终端宿主，见 `tui/src/bridge/spawn.rs`）；终端客户端只是客户端，不在自己进程里起宿主。
//! 图形版开着时 TUI 直接连它，两边看到的是同一个账号、同一份对话；再次启动图形版时亮不亮窗口见 [`handoff`]。
//! `stabledge-tui --self-check` 带 `--tui-self-check <隔离根>` 拉起宿主做冒烟检查，见 [`self_check`]。
//!
//! # 多个终端窗口
//!
//! 连接数不设上限，每条连接各管各的轮次（`stream` / `turn_end` 只推给发起的连接）；账号、界面语言、
//! 手机、专注状态、对话改动走广播（[`broadcast`]）。同一条对话同一时间只跑一轮（[`turn_slot`]），
//! 登录态变化推 `auth_changed`（[`auth_watch`]）。规则与限制见 `docs/tui/多窗口.md`。
//!
//! # 纯终端授权
//!
//! 插件 / MCP 的 OAuth、forge / CLI 的设备码登录走 [`oauth`]（桥 1.4.0），flow 归发起的连接
//! （[`oauth_flows`]）：了结只推给它，断开时全部取消。宿主能力在 `hello.host.capabilities`，
//! 现在有没有屏幕等运行时能力在 `hello.host.runtime_caps`，变了推 `host_capabilities_changed`（[`runtime_caps`]）。

// 账号这一簇（登录、改密、登出、账号服务、额度推送、办公室与团队、服务器表）只经登记点
// `account_gate` 用，StablEdge Me 不编译；本文件是 me-strip [registry]。
#[cfg(not(feature = "me"))]
mod account_billing;
mod account_dispatch;
mod account_gate;
#[cfg(not(feature = "me"))]
mod account_join;
#[cfg(not(feature = "me"))]
mod auth;
#[cfg(not(feature = "me"))]
mod auth_watch;
pub(crate) mod bridge_file;
mod broadcast;
mod capabilities;
mod capabilities_oauth;
mod capabilities_shape;
mod collab_gate;
#[cfg(not(feature = "me"))]
mod company;
mod confirm;
mod conn_account;
mod connection;
mod credential_store;
mod data_recovery;
mod delivery;
mod focus;
mod folder_sync;
mod folders;
mod forge_platform;
mod forge_token;
mod git;
mod handoff;
mod harness;
mod harness_shape;
mod headless_flag;
/// 桥外调用方（纯终端宿主的手机随行业务层）起一轮、审批、续跑、换模型的入口。
pub(crate) mod host_api;
mod host_caps;
mod host_feed;
mod host_shutdown;
#[cfg(not(feature = "me"))]
mod jwt;
#[cfg(not(feature = "me"))]
mod kb_read;
mod line_reader;
pub(crate) mod locale;
mod locale_set;
#[cfg(not(feature = "me"))]
mod login_companies;
#[cfg(not(feature = "me"))]
mod login_guard;
#[cfg(not(feature = "me"))]
mod login_parse;
#[cfg(not(feature = "me"))]
mod login_personal;
#[cfg(not(feature = "me"))]
mod logout;
mod manage;
mod me_core;
mod media;
mod memory_admin;
mod mobile;
mod mode;
mod models;
mod models_shape;
mod notify;
mod oauth;
mod oauth_flows;
mod oauth_text;
mod office;
#[cfg(not(feature = "me"))]
mod password_change;
#[cfg(not(feature = "me"))]
mod password_change_host;
#[cfg(not(feature = "me"))]
mod password_change_relay;
mod projects;
mod protocol;
mod protocol_account;
mod protocol_account_data;
mod protocol_browser;
mod protocol_cli_catalog;
mod protocol_collab;
mod protocol_confirm;
mod protocol_connect;
mod protocol_delivery;
mod protocol_forge;
mod protocol_git;
mod protocol_issues;
mod protocol_manage;
mod protocol_memory;
mod protocol_notify;
mod protocol_secret;
#[cfg(not(feature = "me"))]
mod protocol_services;
pub(crate) mod protocol_settings_write;
mod protocol_subagent;
mod protocol_sync;
mod protocol_task;
mod protocol_task_draft;
mod protocol_task_review;
#[cfg(not(feature = "me"))]
mod protocol_team;
mod protocol_ui_prefs;
#[cfg(not(feature = "me"))]
mod quota_feed;
mod reset_data;
mod restore_state;
mod routes;
mod runtime_caps;
mod secret_card_kind;
mod secret_cards;
mod secret_cards_exec;
mod secret_cards_registry;
pub(crate) mod self_check;
#[cfg(not(feature = "me"))]
mod servers;
#[cfg(not(feature = "me"))]
mod services_dispatch;
#[cfg(not(feature = "me"))]
mod session_days;
mod settings;
mod settings_autostart;
mod settings_shell;
pub(crate) mod settings_write;
/// 存储与更新说明（支 9b：`storage.*`、`changelog.*`）。
mod storage;
/// 纯终端子代理分支与报告存入项目（方案 C 支10a）。
mod subagent_branches;
mod task_draft;
mod task_events;
mod task_methods;
mod task_notice;
mod task_review;
#[cfg(not(feature = "me"))]
mod team;
mod team_notify;
mod text;
mod thread_sync;
mod threads;
mod threads_manage;
mod turn;
mod turn_attachments;
mod turn_changes;
mod turn_hitl;
mod turn_mode;
mod turn_sink;
mod turn_slot;
mod turn_task_graph;
/// `turn.send.unattended`：命令行无人值守轮（Q-318 G3）。
mod turn_unattended;
/// 与图形版共用的界面偏好（「展开所有执行过程」）：`hello.host.ui_prefs` 与 `ui_prefs_changed`。
pub(crate) mod ui_prefs;
mod ui_prefs_set;
mod update_policy;
mod version;
mod workspace;

#[cfg(test)]
mod structure_tests;

/// 宿主投递环（`host::delivery`）起无连接的一轮（见 [`delivery`]）。
pub(crate) use delivery::{
    abort as abort_delivery_turn, refuse as refuse_delivery, start as start_delivery_turn,
    thread_busy, DeliverySource, DeliverySpec, StartError, Started,
};
pub(crate) use handoff::{second_launch_plan, SecondLaunch};
/// 无窗口启动（`--headless`、自检宿主、纯终端宿主）的判断在 [`headless_flag`]，桥外照旧从这里引。
pub(crate) use headless_flag::{force_headless, headless_requested, is_headless_argv};
/// 同事三线错误码：手机确认转发卡由纯终端宿主执行时回给手机（`mobile::colleague_phone_exec`）。
pub(crate) use protocol_collab::codes as collab_codes;
pub(crate) use protocol_delivery::codes as delivery_codes;
/// 前端读 / 清已存会话时记一笔，`auth.status` 的 `restore` 据此报（见 [`restore_state`]）。
/// 只有团队版的会话命令（`commands::auth`）调，Me 不编。
#[cfg(not(feature = "me"))]
pub(crate) use restore_state::{note_session_cleared, note_session_loaded};
pub(crate) use self_check::is_self_check;
/// 任务中心推给终端：运行记录落盘（`core_runs::save_run`）、notify 节点（见 [`task_events`]）。
pub(crate) use task_events::{notify_task_notify, notify_task_run_changed};
/// 任务中心定时任务到期、宿主引擎跑不了、要图形版窗口来跑（`task_sched::headless_due`，见 [`task_notice`]）。
pub(crate) use task_notice::{notify_task_needs_gui, NeedsGuiNotice};
/// 宿主任务引擎里有节点在等人工审核（`task_engine::review`，见 [`task_review`]）。
pub(crate) use task_review::notify_task_review_pending;
/// 宿主语言包只嵌入用到的键：启动时登记缺键 warn（见 [`text`]）。
pub(crate) use text::install_missing_key_log;
/// 宿主写库点通知终端「对话变了」（见 [`thread_sync`]）。
pub(crate) use thread_sync::{
    kinds as thread_change, notify as thread_changed, remember_turn_model,
    RETITLED_FIELD as CHANNEL_RETITLED_FIELD,
};
pub(crate) use turn_sink::TurnEnd;

/// 图形版专注命令（`commands::focus`）用：终端版 runner 有没有活动会话、能不能截屏幕和窗口。
pub(crate) use focus::any_active as focus_runner_active;
#[cfg(feature = "focus-screen")]
pub(crate) use focus::capture_probe as focus_capture_probe;

/// 按宿主当前界面语言渲染一条 `tui` 文案（给桥外的宿主命令用，实现在 `text`）。
pub(crate) fn render_text(key: &str, params: &[(&str, &str)]) -> String {
    text::render(key, params)
}

/// 宿主正常退出时删掉自己写的桥文件（`RunEvent::Exit`），开着的终端窗口重连时不再拿旧端口去连。
pub(crate) fn remove_bridge_file() {
    bridge_file::remove_own();
}

/// 只听回环地址，端口由系统分配。
const LISTEN_ADDR: &str = "127.0.0.1:0";
/// 桥文件格式版本（`tui-bridge.json` 的 `version`，客户端据此判断读不读得懂），不是线上协议版本 `protocol::PROTOCOL_VERSION`。
const BRIDGE_FILE_VERSION: u32 = 1;
const LOG_TARGET: &str = "stabledge::tui_bridge";

fn new_token() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

/// 起监听。失败只记日志：图形版照常可用，只是终端连不上。图形版（`app_lifecycle/setup.rs`）
/// 和终端宿主（`host::headless`）都在 `AppState` 就绪后调。
pub(crate) fn spawn() {
    crate::runtime::spawn_background(async move {
        if let Err(error) = serve().await {
            tracing::warn!(target: LOG_TARGET, %error, "tui bridge stopped");
        }
    });
}

async fn serve() -> std::io::Result<()> {
    let listener = tokio::net::TcpListener::bind(LISTEN_ADDR).await?;
    let port = listener.local_addr()?.port();
    let token = new_token();
    bridge_file::write(port, &token)?;
    // 端口和令牌只在桥文件里，不进日志。
    tracing::info!(target: LOG_TARGET, "tui bridge listening");
    update_policy::spawn_refresh();
    mobile::spawn_forwarders();
    thread_sync::spawn_forwarders();
    folder_sync::spawn_forwarders();
    account_gate::spawn_forwarders();
    runtime_caps::spawn();
    notify::spawn_forwarder();
    team_notify::spawn_forwarder();
    git::spawn_forwarder();
    subagent_branches::spawn_forwarder();
    manage::issues::spawn_forwarders();
    manage::team_collab::spawn_forwarder();
    memory_admin::spawn_forwarder();
    me_core::spawn_forwarder();
    loop {
        let (stream, peer) = listener.accept().await?;
        if !peer.ip().is_loopback() {
            continue;
        }
        let token = token.clone();
        crate::runtime::spawn_background(async move {
            connection::run(stream, token).await;
        });
    }
}

#[cfg(test)]
#[path = "mod_tests.rs"]
mod tests;
