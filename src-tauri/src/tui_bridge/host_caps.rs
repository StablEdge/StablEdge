//! `hello.host`：能力清单与运行环境（`/status` 显示用；从 `oauth.rs` 拆出，现在有没有屏幕等运行时能力由
//! [`super::runtime_caps`] 再补）。
//!
//! 能力清单按 [`SECTIONS`] 的顺序汇总各族自己声明的能力串（多在各自的 `protocol_*.rs`），这里不替它们列。
//! 加一族：在 [`SECTIONS`] 末尾加一行。顺序就是线上顺序，以后只增不改。

use serde_json::{json, Value};

use super::protocol::MOBILE_CAPABILITIES;
use super::protocol_ui_prefs::fields::UI_PREFS as UI_PREFS_FIELD;

/// `hello.host.capabilities` 的字面值逐字照抄 tui `protocol/host_info.rs`，以后只增不改；专注那段在
/// [`super::focus::capabilities`]。
/// 通知中心（`notifications.*` 与 `notifications_changed`）：两种宿主都列。
const NOTIFICATIONS_CENTER_CAPABILITY: &str = "notifications.center";
/// 宿主推 `notify` / `notify_retract`：只有纯终端宿主列（图形版的系统通知由前端发，不推给终端）。
const NOTIFY_TERMINAL_CAPABILITY: &str = "notify.terminal";
/// GUI 壳协议 v1（Q-300，桥 1.8.0）：宿主支持核心集、`turn.send.attachments` 和 stdio 转发器；两种宿主都列。
/// 只有自制壳看它，终端客户端 `protocol/host_info.rs` 没有对应常量；`check:app-shell` 查这个字面量。
pub(super) const APP_SHELL_CAPABILITY: &str = "app_shell.v1";
/// 命令行接入（Q-316 / Q-318，桥 1.9.0）：`turn_end` 带 `outcome` / `code`；`turn.send` 收 `unattended`
/// （权限不超过 `settings.safety.cli_unattended_profile`）。两种宿主都列。
pub(super) const CLI_CAPABILITIES: [&str; 2] = ["turn.outcome", "turn.unattended"];
/// 关键词命中提醒（Q-314，桥 1.9.0）：`notifications.context` / `notifications.act`、`auth.content_audit.ack`、
/// `auth.status.content_audit` 与 `TUI_BRIDGE_NOTICE_*`；两种宿主都列。
const CONTENT_AUDIT_CAPABILITY: &str = "notifications.content_audit";

/// 一段能力串：往清单末尾追加本族这次要列的几项。
type Section = fn(&mut Vec<&'static str>);

/// 本宿主的能力清单，顺序固定：专注终端、（屏幕与窗口）、对话管理、四类授权、手工粘贴、通知中心、
/// （终端提醒）、确认卡、手机设置（中转开关、公钥确认、设备安全档，见 `protocol_mobile.rs`）、
/// 只读设置与诊断、账号与密钥入口、能力管理面、（退出宿主）、Office 文档与媒体（支2b）、git 面板、
/// 子代理分支（支10a）、任务人工审核（支1a）、任务中心（支1b）、任务档草稿（支2a）、任务与问题表（支7b）、
/// 项目与远程（支9a）、办公室与团队（支3）、账号服务（支5a）、数据找回与（重置当前账号）（支5b）、界面偏好（Q-276）、
/// 终端改设置（`protocol_settings_write.rs`）、记忆与规则与沙箱联网（`protocol_memory.rs`）、存储与更新说明（支9b）、
/// 代码托管与默认 shell、开机自启（支10b）、终端类登录前台代跑（C10）、保管箱与 Agent 浏览器设置（C9）、侧栏分组、
/// GUI 壳协议（Q-300）、命令行接入（Q-316 / Q-318）、关键词命中提醒（Q-314）。
const SECTIONS: &[Section] = &[
    |list| list.extend(super::focus::capabilities()),
    |list| list.extend(super::threads_manage::capabilities()),
    |list| list.extend(super::oauth::CAPABILITIES),
    notifications,
    |list| list.extend(super::protocol::confirm::CAPABILITIES),
    |list| list.extend(MOBILE_CAPABILITIES),
    // 只读设置与诊断（`protocol_settings.rs`）。
    |list| list.extend(super::protocol::settings::capabilities::STATIC),
    |list| list.extend(super::account_dispatch::capabilities()),
    |list| list.extend(super::manage::capabilities()),
    // `host.shutdown` 只有真正实现它的纯终端宿主列。
    |list| list.extend(super::host_shutdown::capability()),
    |list| {
        list.extend(
            super::office::capabilities()
                .into_iter()
                .chain(super::media::capabilities()),
        )
    },
    // 纯终端 git 面板（`protocol_git.rs`，支10a）。
    |list| list.extend(super::git::capabilities()),
    // 子代理分支与报告存入项目（`protocol_subagent.rs`，支10a）。
    |list| list.extend(super::subagent_branches::capabilities()),
    // 任务人工审核（`protocol_task_review.rs`）。
    |list| list.extend(super::protocol::task_review::capabilities::STATIC),
    // 任务、问题表与派发白名单（`protocol_issues.rs`）。
    |list| list.extend(super::manage::issues::capabilities()),
    // 项目管理、已归档对话、全局搜索、SSH 主机（`protocol_projects.rs`）。
    |list| list.extend(super::projects::capabilities()),
    // 办公室与团队（`protocol_team.rs`）：团队模式、团队管理；StablEdge Me 没有（登记点 `account_gate`）。
    |list| list.extend(super::account_gate::team_capabilities()),
    // 任务中心（`protocol_task.rs`）。
    |list| list.extend(super::protocol::task::capabilities::STATIC),
    // 终端任务档的草稿方法（`protocol_task_draft.rs`）。
    |list| list.extend(super::protocol::task_draft::capabilities::STATIC),
    // 账号服务（支5a）：邀请码加入、本月额度、知识库只读（`protocol_services.rs`）。
    |list| list.extend(super::account_gate::services_capabilities()),
    // 本地模型核心 `/models`（`protocol_me.rs`）：只有 StablEdge Me 列。
    |list| list.extend(super::me_core::capabilities()),
    // 数据找回（两种宿主）与重置当前账号（只有纯终端宿主）（`protocol_account_data.rs`，支5b）。
    |list| {
        list.extend(super::data_recovery::capabilities());
        list.extend(super::reset_data::capability());
    },
    // 与图形版共用的界面偏好（`protocol_ui_prefs.rs`）：两种宿主都列。
    |list| list.extend(super::ui_prefs::CAPABILITIES),
    |list| list.extend(super::settings_write::capabilities()),
    // 记忆、本对话记忆、项目规则、沙箱联网（`protocol_memory.rs`）。
    |list| list.extend(super::memory_admin::capabilities()),
    // 存储与更新说明（`protocol_storage.rs`，支9b）。
    |list| list.extend(super::storage::capabilities()),
    // 纯终端代码托管（支10b）。
    |list| list.extend(super::forge_platform::capabilities()),
    // 终端里能改的两项设置（支10b N18 / N22）。
    |list| list.extend(super::settings_shell::capabilities()),
    |list| list.extend(super::settings_autostart::capabilities()),
    // 终端类登录前台代跑与重查（C10）。
    |list| list.push(super::oauth::RUN_HERE_CAPABILITY),
    // 保管箱与 Agent 浏览器设置（C9，`protocol_browser.rs`）。
    |list| list.extend(super::protocol::browser::CAPABILITIES),
    // 侧栏分组（`protocol_folders.rs`，桥 1.6.0）。
    |list| list.extend(super::folders::capabilities()),
    // GUI 壳协议 v1（桥 1.8.0）。
    |list| list.push(APP_SHELL_CAPABILITY),
    // 命令行接入（桥 1.9.0）。
    |list| list.extend(CLI_CAPABILITIES),
    // 关键词命中提醒（Q-314，桥 1.9.0）。
    // StablEdge Me 没有统一同步（D12b），不声明消息中心与内容合规。
    |list| {
        if !cfg!(feature = "me") {
            list.push(CONTENT_AUDIT_CAPABILITY);
        }
    },
];

fn notifications(list: &mut Vec<&'static str>) {
    if !cfg!(feature = "me") {
        list.push(NOTIFICATIONS_CENTER_CAPABILITY);
    }
    // 本机提醒推给终端（`crate::notify`），Me 照常。
    if crate::host::role::is_terminal_host() {
        list.push(NOTIFY_TERMINAL_CAPABILITY);
    }
}

/// 本宿主的能力清单（顺序见 [`SECTIONS`]）。
pub(super) fn host_capabilities() -> Vec<&'static str> {
    let mut list = Vec::new();
    for section in SECTIONS {
        section(&mut list);
    }
    list
}

/// `hello.host`：能力清单、运行环境与界面偏好快照（`ui_prefs`，见 [`super::ui_prefs::hello`]）。
pub(super) fn hello_host() -> Value {
    json!({
        "capabilities": host_capabilities(),
        "environment": crate::host::environment::current(),
        UI_PREFS_FIELD: super::ui_prefs::hello(),
    })
}

#[cfg(test)]
#[path = "host_caps_tests.rs"]
mod tests;
