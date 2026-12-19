/// 成组门控（逐行写会让本文件超行数上限）：`gui_only!` 只有图形版有，`team_only!` 只属于团队版（Me 不编）。
macro_rules! gui_only {
    ($($item:item)*) => { $(#[cfg(feature = "gui")] $item)* };
}
macro_rules! team_only {
    ($($item:item)*) => { $(#[cfg(not(feature = "me"))] $item)* };
}

pub mod agent;
pub mod agent_browser_settings_core;
pub mod app_identity;
pub mod app_info;
#[cfg(feature = "codegen")]
pub mod archive;
pub mod archive_core;
/// 团队版账号登录的会话存取与身份切换；Me 不编（公开导出树不带）。
#[cfg(not(feature = "me"))]
pub mod auth;
pub mod browser_credential;
pub mod browser_credential_core;
pub(crate) mod browser_profile_pending;
pub mod browser_tab;
gui_only! {
    pub mod agent_browser_settings;
    pub mod autostart;
    pub mod browser_context_menu;
    pub mod browser_data_clear;
    pub mod browser_download;
    pub(crate) mod browser_download_url;
    pub mod browser_history_menu;
    pub mod browser_identity;
    pub mod browser_login_detect;
    pub mod browser_native_menu;
    pub mod browser_open;
    pub mod browser_profile;
    pub mod browser_theme;
    pub mod browser_webview_env;
    pub mod changelog;
    pub(crate) mod child_webview;
}
/// 更新说明的读取主体（不门控，图形版 `changelog` 与终端桥共用）。
pub(crate) mod changelog_core;
// 对话未发出消息：只有图形版前端的输入框用（Q-286-3）；删对话时的清理在 `storage::db::thread_outbox`，两种构建都编。
#[cfg(feature = "gui")]
pub mod chat_outbox;
#[cfg(feature = "gui")]
pub mod cicd;
pub(crate) mod cicd_context;
pub mod cicd_conversations;
pub mod cli;
#[cfg(feature = "gui")]
pub mod cli_catalog;
#[cfg(feature = "gui")]
pub mod code_node;
// 只属于团队版（同事转发经 UB）；与 command_registry/collab.rs 的逐条 cfg 成对（StablEdge Me D12）。
#[cfg(all(feature = "gui", not(feature = "me")))]
pub mod colleague_share;
#[cfg(not(feature = "me"))]
pub(crate) mod colleague_share_core;
pub mod connect_hub;
pub(crate) mod core_host;
pub mod credentials;
pub mod data_recovery;
gui_only! {
    pub mod data_recovery_commands;
    pub mod desktop_notification;
    pub mod desktop_notification_view;
}
// 受信设备转发的是 UB 登录 / 改密 / 登出，只属于团队版；Me 公开树里没有这个文件。
#[cfg(not(feature = "me"))]
pub mod device_trust;
#[cfg(feature = "gui")]
pub mod diagnostics;
#[cfg(feature = "gui")]
pub mod dispatch_allowlist;
pub(crate) mod dispatch_allowlist_core;
#[cfg(feature = "gui")]
pub mod edit_changes;
#[cfg(feature = "gui")]
pub mod edit_session;
pub mod error;
pub mod file_manager;
pub mod file_open;
#[cfg(feature = "gui")]
pub mod flow_http;
pub mod flow_http_core;
#[cfg(feature = "focus-screen")]
pub mod focus;
gui_only! {
    pub mod focus_file;
    pub mod focus_pick;
    pub mod focus_portal;
    pub mod focus_remote;
    pub mod focus_store;
    pub mod focus_terminal;
    pub mod folders;
}
pub mod forge;
#[cfg(feature = "gui")]
pub mod forge_onboard;
pub mod forge_onboard_core;
pub mod forge_platform_core;
#[cfg(feature = "gui")]
pub mod fs_read_head;
#[cfg(feature = "gui")]
pub mod fs_watch;
pub mod git;
pub mod git_core;
pub mod git_parallel_core;
gui_only! {
    pub mod git_merge;
    pub mod git_parallel;
    pub mod git_publish;
    pub mod git_write;
    pub mod graphics_capability;
    pub mod html_annotation;
    pub mod html_preview;
    pub mod invite_join;
    pub mod issue_actor_names;
}
pub mod issue_colleague;
team_only! {
    pub mod issue_colleague_dispatch;
    mod issue_colleague_dispatch_entry;
    mod issue_colleague_dispatch_host;
    mod issue_colleague_recall;
    pub(crate) mod issue_colleague_relation;
    #[cfg(feature = "gui")]
    pub mod issue_colleague_task;
    pub(crate) mod issue_colleague_task_core;
    pub(crate) mod issue_colleague_task_sync;
}
gui_only! {
    pub mod issue_delivery;
    pub mod issue_dispatch_records;
    pub mod issue_exec_cap;
}
pub(crate) mod issue_exec_cap_core;
#[cfg(feature = "gui")]
pub mod issue_ext_audit;
// 外部任务平台的审批决定与来源开关只属于团队版（Me 档 `issues::platform` 的接入面不编）。
team_only! {
    pub mod issue_ext_decide;
    #[cfg(feature = "gui")]
    pub mod issue_ext_source;
    pub mod issue_ext_source_core;
}
#[cfg(feature = "gui")]
pub mod issue_intake;
mod issue_intake_connection;
pub mod issue_intake_core;
pub(crate) mod issue_intake_decide;
mod issue_intake_followup;
gui_only! {
    pub mod issue_intake_judge;
    pub mod issue_intake_notify;
    pub mod issue_intake_report;
    pub mod issue_intake_voided;
}
mod issue_new_thread;
#[cfg(feature = "gui")]
pub mod issue_self_start;
pub mod issue_store;
// 任务双向同步与每任务同步路由只属于团队版（Me 档 `issues::sync` 不编）。
team_only! {
    #[cfg(feature = "gui")]
    pub mod issue_sync;
    pub mod issue_sync_core;
    #[cfg(feature = "gui")]
    pub mod issue_sync_route;
}
#[cfg(feature = "gui")]
pub mod issue_todo;
pub(crate) mod issue_todo_core;
pub(crate) mod issue_view_core;
#[cfg(feature = "gui")]
pub mod issue_writeback;
pub(crate) mod issue_writeback_core;
pub mod mcp;
pub mod mcp_tools;
pub mod media;
pub mod media_download;
gui_only! {
    pub mod launch_integrity;
    pub mod memory_admin;
    pub mod native_file_dialog;
    pub mod office;
}
pub(crate) mod office_core;
#[cfg(feature = "gui")]
pub(crate) mod office_docx_copy;
pub(crate) mod office_external;
gui_only! {
    pub mod office_version;
    pub mod office_xlsx;
    pub mod peer_inbox;
    mod plugin_host_net_blob;
    mod plugin_host_preview;
}
pub mod plugins;
pub mod power_pack;
#[cfg(feature = "gui")]
pub mod project_rules;
pub mod qr_code;
#[cfg(feature = "gui")]
pub mod remote;
pub mod remote_core;
#[cfg(feature = "gui")]
pub mod sandbox_network;
#[cfg(feature = "gui")]
pub mod sandbox_status;
pub mod scope_guard;
// 输入框截图：框选窗口与全局快捷键，只有图形版有。
#[cfg(feature = "gui")]
pub mod screenshot;
pub mod secret_env;
#[cfg(feature = "gui")]
pub mod secret_env_group;
pub mod secret_env_group_core;
pub mod secret_env_remote;
pub mod sidecar;
pub mod skills;
pub mod storage;
pub mod storage_reset;
pub mod storage_reset_core;
#[cfg(feature = "gui")]
pub mod subagent_branches;
pub mod subagent_branches_core;
pub mod subagent_report_core;
gui_only! {
    pub mod subagent_report_save;
    pub mod system_metrics;
    #[cfg(target_os = "linux")]
    mod system_metrics_linux;
}
pub mod tap_data;
#[cfg(feature = "gui")]
pub mod task_exec;
pub mod task_exec_core;
pub mod task_storage;
pub(crate) mod team_colleague;
#[cfg(feature = "gui")]
pub mod team_role_library;
#[cfg(feature = "gui")]
pub mod team_role_memory;
pub mod team_store;
gui_only! {
    pub mod team_task;
    pub mod team_workspace;
    pub mod terminal;
    pub mod terminal_agent;
    pub mod thread_access_scope;
    pub mod thread_error_notice;
}
pub mod thread_link;
#[cfg(feature = "gui")]
pub mod thread_memory;
#[cfg(feature = "gui")]
pub mod thread_question;
pub(crate) mod thread_question_core;
#[cfg(feature = "gui")]
pub mod thread_safety;
#[cfg(feature = "gui")]
pub mod thread_schedule;
pub mod thread_schedule_core;
gui_only! {
    pub mod tray_exit;
    pub(crate) mod tray_presence;
    pub mod ui_font;
}
pub mod ui_preferences;
gui_only! {
    pub mod ui_theme;
    pub mod update_exit_install;
    pub mod update_release_image;
    pub mod update_staging;
}
#[cfg(feature = "dictation")]
pub mod voice_input;
gui_only! {
    pub mod web_research;
    pub mod window;
    pub(crate) mod window_backdrop;
    pub(crate) mod window_backdrop_style;
    pub mod window_backdrop_wallpaper;
    pub(crate) mod window_close_policy;
    pub mod window_form;
    pub(crate) mod window_geometry;
    pub(crate) mod window_login_restore;
    pub(crate) mod window_reshow;
    pub mod window_threads;
    pub mod window_workspace;
    pub mod workspace;
}
pub mod workspace_core;
pub(crate) mod workspace_host;
#[cfg(feature = "gui")]
pub mod workspace_search;
pub(crate) mod workspace_sync;
