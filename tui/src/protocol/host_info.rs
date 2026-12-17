//! `hello` 里宿主报的、几处界面共用的事实：能力清单（`hello.host.capabilities`）和更新查询的状态。
//!
//! 能力清单（对齐稿 v2 9.2 第 1 条）：**字段缺失 ≠ 空数组**。旧宿主没有这个字段，按「全都支持」处理；
//! 字段存在时，不在清单里的入口要藏起来。取值先定死 5 个，以后只增不改，不认识的值忽略。
//! 这里只写客户端用到的 4 个；`dictation`（听写）等客户端做了入口再加常量。宿主收到它没有的能力的请求时回 `TUI_BRIDGE_UNSUPPORTED`，客户端当场报错、不重试。

use serde_json::Value;

use crate::protocol::focus::{FocusCaps, REASON_HOST_UNSUPPORTED};

/// `hello` 里宿主信息的对象名和其中能力清单的字段名。
const HOST_FIELD: &str = "host";
const CAPABILITIES_FIELD: &str = "capabilities";
/// 专注能选终端。
pub const FOCUS_TERMINAL: &str = "focus.terminal";
/// 专注能选屏幕。
pub const FOCUS_SCREEN: &str = "focus.screen";
/// 专注能选窗口。
pub const FOCUS_WINDOW: &str = "focus.window";
/// 授权类能力（对齐稿 v2 9.5，桥 1.4.0）：字面值以这里为准，宿主逐字照抄。
/// 宿主支持桥上的 `plugin.oauth.*`（插件 OAuth）。
pub const PLUGIN_OAUTH: &str = "plugin.oauth";
/// 宿主支持 `mcp.oauth.*`。
pub const MCP_OAUTH: &str = "mcp.oauth";
/// 宿主支持 `forge.oauth.*`（设备码）。
pub const FORGE_OAUTH: &str = "forge.oauth";
/// 宿主支持 `cli.login.*`。
pub const CLI_LOGIN: &str = "cli.login";
/// 宿主接受把浏览器地址栏的回调地址粘回来（`*.complete_manual`）。
pub const OAUTH_MANUAL_PASTE: &str = "oauth.manual_paste";
/// 账号与密钥入口（plan-c-t1b）：宿主有 `auth.change_password`。
pub const AUTH_CHANGE_PASSWORD: &str = "auth.change_password";
/// 宿主登记并收口密钥类提问卡（`question.secret_submit`）。
pub const QUESTION_SECRET_INPUT: &str = "question.secret_input";
/// 宿主有 `forge.token.url` / `forge.account.add`（个人令牌）。
pub const FORGE_TOKEN: &str = "forge.token";
/// `threads.messages` 认 `before`（往前翻页）。
pub const THREADS_MESSAGES_BEFORE: &str = "threads.messages.before";
/// 宿主有 `ui_locale.set`（只有纯终端宿主列）。
pub const UI_LOCALE_SET: &str = "ui_locale.set";
/// 宿主带的 sidecar 认「当前前端处理不了」标记（plan-c-caps）。
pub const QUESTION_UNSUPPORTED_MARKER: &str = "question.unsupported_marker";
/// 宿主有 `question.confirm.prepare` / `question.confirm`（t1f）。
pub const QUESTION_CONFIRM: &str = "question.confirm";
/// 宿主能执行派发卡。
pub const QUESTION_CONFIRM_TASK_DISPATCH: &str = "question.confirm.task_dispatch";
/// 宿主能执行任务操作卡（含外部审批）。
pub const QUESTION_CONFIRM_TASK_ACTION: &str = "question.confirm.task_action";
/// 宿主能执行转发卡（支7a）。
pub const QUESTION_CONFIRM_SHARE: &str = "question.confirm.share";
/// 同事协作（支7a）：字面值与宿主 `tui_bridge/protocol_collab.rs::capabilities` 逐字一致。
/// 宿主有 `collab.colleagues.search` / `collab.share.summary`。
pub const COLLAB_COLLEAGUES: &str = "collab.colleagues";
/// 宿主有同事消息、同事任务（`/inbox`）与 `collab_inbox_changed`。
pub const COLLAB_INBOX: &str = "collab.inbox";
/// 能力管理面（方案 C t1c）：字面值与宿主 `tui_bridge/manage/mod.rs::OWN_CAPABILITIES` 逐字一致。
/// 宿主支持 `manage.list`（`/manage` 面板与 Ctrl+E 跟它走）。
pub const MANAGE_LIST: &str = "manage.list";
/// 宿主支持 `skill.set_enabled`。
pub const SKILL_MANAGE: &str = "skill.manage";
/// 宿主支持 `mcp.get` / 启停 / 信任 / 工具 / 重连 / 测试 / 日志。
pub const MCP_MANAGE: &str = "mcp.manage";
/// 宿主支持 `mcp.upsert` / `mcp.delete` / `mcp.secret.*`（字段表单）。
pub const MCP_CONFIG: &str = "mcp.config";
/// 宿主支持 `cli.set_enabled` / `cli.redetect` / `cli.detail`。
pub const CLI_MANAGE: &str = "cli.manage";
/// 宿主支持 `cli.login.start` 的 `step: "setup"`（先初始化再登录）。
pub const CLI_LOGIN_SETUP: &str = "cli.login.setup";
/// 管理类能力（方案 C t1e）：宿主支持 `issue_sync.*`（任务同步）。
pub const ISSUE_SYNC_MANAGE: &str = "issue_sync.manage";
/// 宿主支持 `intake.*`、`ext_source.*`（接单设置、外部来源）。
pub const INTAKE_MANAGE: &str = "intake.manage";
/// 宿主支持 `secret_env.group.*`（密钥分组）。
pub const SECRET_ENV_GROUPS: &str = "secret_env.groups";
/// 宿主支持 `schedules.*`（对话定时管理）。
pub const SCHEDULES_MANAGE: &str = "schedules.manage";
/// 任务、问题表与派发白名单（支 7b）：字面值同宿主 `tui_bridge/protocol_issues.rs`。
/// 宿主支持 `issues.*`（`/issues`）。
pub const ISSUES_MANAGE: &str = "issues.manage";
/// 宿主支持 `questions.*`（`/questions`）。
pub const QUESTIONS_MANAGE: &str = "questions.manage";
/// 宿主支持 `dispatch_allowlist.*`（`/allowlist`）。
pub const DISPATCH_ALLOWLIST: &str = "dispatch.allowlist";
/// 宿主支持 `task.*`（任务中心：列表、用宿主任务引擎运行、取消、运行记录），字面值同宿主 `protocol_task.rs`。
pub const TASK_RUN_HEADLESS: &str = "task.run.headless";
/// 这几项宿主必须明确列出才算有：不报清单的老宿主（桥 1.3.0）没有这些方法，
/// 当成有会把入口亮出来、一调就是 UNKNOWN_METHOD。
const LISTED_ONLY: [&str; 31] = [
    PLUGIN_OAUTH,
    MCP_OAUTH,
    FORGE_OAUTH,
    CLI_LOGIN,
    OAUTH_MANUAL_PASTE,
    AUTH_CHANGE_PASSWORD,
    QUESTION_SECRET_INPUT,
    FORGE_TOKEN,
    THREADS_MESSAGES_BEFORE,
    UI_LOCALE_SET,
    QUESTION_UNSUPPORTED_MARKER,
    QUESTION_CONFIRM,
    QUESTION_CONFIRM_TASK_DISPATCH,
    QUESTION_CONFIRM_TASK_ACTION,
    QUESTION_CONFIRM_SHARE,
    COLLAB_COLLEAGUES,
    COLLAB_INBOX,
    MANAGE_LIST,
    SKILL_MANAGE,
    MCP_MANAGE,
    MCP_CONFIG,
    CLI_MANAGE,
    CLI_LOGIN_SETUP,
    ISSUE_SYNC_MANAGE,
    INTAKE_MANAGE,
    SECRET_ENV_GROUPS,
    SCHEDULES_MANAGE,
    ISSUES_MANAGE,
    QUESTIONS_MANAGE,
    DISPATCH_ALLOWLIST,
    TASK_RUN_HEADLESS,
];

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct HostInfo {
    /// 宿主报的能力清单；`None` 是旧宿主没报（全都支持）。
    capabilities: Option<Vec<String>>,
    /// 宿主最近一次没查到更新策略、手里也没有结果（状态栏灰字，不挡操作）。
    pub update_check_failed: bool,
    /// 更新通道不可用（`hello.update.channel = unavailable`）：状态栏不提示，只在 `/status` 说一行。
    pub update_unavailable: bool,
}

impl HostInfo {
    /// 从 `hello` 应答取能力清单；更新状态由 [`HostInfo::set_update`] 另记（推送 `update_policy` 也会改它）。
    pub fn parse(hello: &Value) -> Self {
        let capabilities = hello[HOST_FIELD][CAPABILITIES_FIELD]
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            });
        let mut info = Self {
            capabilities,
            ..Self::default()
        };
        info.set_update(&hello["update"]);
        info
    }

    /// 记下 `hello.update` / `update_policy` 里的查询状态。
    pub fn set_update(&mut self, update: &Value) {
        self.update_unavailable = crate::update::channel_unavailable(update);
        self.update_check_failed = crate::update::check_failed(update);
    }

    /// 宿主有没有这项能力。没报清单的旧宿主：授权类（[`LISTED_ONLY`]）一律没有，其余一律有。
    pub fn has(&self, capability: &str) -> bool {
        match &self.capabilities {
            Some(listed) => listed.iter().any(|item| item == capability),
            None => !LISTED_ONLY.contains(&capability),
        }
    }

    /// 按能力清单收窄专注能力：没有的那一类当成不可用，原因写「这个宿主不支持」。
    pub fn restrict_focus(&self, caps: Option<FocusCaps>) -> Option<FocusCaps> {
        let mut caps = caps?;
        if !self.has(FOCUS_TERMINAL) {
            caps.terminals = false;
        }
        let screen = self.has(FOCUS_SCREEN);
        let window = self.has(FOCUS_WINDOW);
        for (allowed, availability) in [(screen, &mut caps.screens), (window, &mut caps.windows)] {
            if !allowed {
                availability.available = false;
                availability.reason = Some(REASON_HOST_UNSUPPORTED.to_owned());
            }
        }
        if !screen && !window {
            caps.visual = false;
            caps.reason = Some(REASON_HOST_UNSUPPORTED.to_owned());
        }
        Some(caps)
    }
}

#[cfg(test)]
#[path = "host_info_tests.rs"]
mod tests;

/// 只读设置与诊断（宿主 `tui_bridge/protocol_settings.rs`）：与方法同名，必须明确列出才算有
/// （见 [`HostInfo::lists`]；不报清单的老宿主没有这些方法）。
pub const DIAG_LAST_EXIT: &str = "diag.last_exit";
pub const DIAG_LOG_BUNDLE: &str = "diag.log_bundle";
pub const SETTINGS_SAFETY: &str = "settings.safety";
/// 手机三项设置（宿主 `tui_bridge/protocol_mobile.rs`），同样必须明确列出才算有：
/// 中转开关、安全公钥确认卡、每台手机的「允许此手机调整安全档」。
pub const MOBILE_RELAY: &str = "mobile.relay";
pub const MOBILE_SAFETY_KEY: &str = "mobile.safety_key";
pub const MOBILE_DEVICE_SAFETY: &str = "mobile.device_safety";
/// Office 文档与媒体（宿主 `tui_bridge/protocol_office.rs`、`protocol_media.rs`），同样必须明确列出：
/// 读文档（`/doc`）、恢复版本（`/doc restore`）、媒体另存与转写（`/media`）。
pub const OFFICE_READ: &str = "office.read";
pub const OFFICE_RESTORE: &str = "office.restore";
pub const MEDIA_MANAGE: &str = "media.manage";
/// 办公室与团队（宿主 `tui_bridge/protocol_team.rs::CAPABILITIES`，支3），同样必须明确列出才算有：
/// `turn.send` 接受团队模式、办公室可写；团队、角色、资料管理方法。只有团队版用（StablEdge Me 不编）。
#[cfg(not(feature = "me"))]
pub const MODE_TEAM: &str = "mode.team";
#[cfg(not(feature = "me"))]
pub const TEAM_MANAGE: &str = "team.manage";
/// 终端改设置（宿主 `tui_bridge/protocol_settings_write.rs`，方案 C N7–N12）：总开关加每个可写的
/// section 一项（`settings.write.<section>`），同样必须明确列出才算有；没列的 section 在 `/settings`
/// 里只读。
pub const SETTINGS_WRITE: &str = "settings.write";
pub const SETTINGS_WRITE_RUNTIME: &str = "settings.write.runtime";
pub const SETTINGS_WRITE_PROMPT_SUPPLEMENT: &str = "settings.write.prompt_supplement";
pub const SETTINGS_WRITE_SAFETY: &str = "settings.write.safety";
pub const SETTINGS_WRITE_WEB_RESEARCH: &str = "settings.write.web_research";
pub const SETTINGS_WRITE_SUBAGENT_WS: &str = "settings.write.subagent_ws";
pub const SETTINGS_WRITE_MODELS: &str = "settings.write.models";
/// 存储与更新说明（宿主 `tui_bridge/protocol_storage.rs`），同样必须明确列出：占用（`/storage usage`）、
/// 数据位置与迁移（`/storage locations`、`/storage migrate`）、清理与保留天数、预算（`/storage cleanup`、
/// `/storage retention`、`/storage budget`）、更新说明（`/changelog`）。
pub const STORAGE_USAGE: &str = "storage.usage";
pub const STORAGE_LOCATIONS: &str = "storage.locations";
pub const STORAGE_CLEANUP: &str = "storage.cleanup";
pub const CHANGELOG: &str = "changelog";
/// 通知中心（宿主 `tui_bridge/host_caps.rs`）：`notifications.list` / `mark` / `read_all` 与
/// `notifications_changed`；关键词命中提醒（Q-314）的详情、处置另列一项。同样必须明确列出。
/// 这两项只有团队版用（StablEdge Me 没有通知中心和内容合规）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const NOTIFICATIONS_CENTER: &str = "notifications.center";
#[cfg_attr(feature = "me", allow(dead_code))]
pub const NOTIFICATIONS_CONTENT_AUDIT: &str = "notifications.content_audit";

impl HostInfo {
    /// 宿主明确列出了这项能力（不报清单的老宿主一律没有）。
    pub fn lists(&self, capability: &str) -> bool {
        self.capabilities
            .as_ref()
            .is_some_and(|listed| listed.iter().any(|item| item == capability))
    }
}

/// `hello.host` 里宿主现在能做哪些事的快照（宿主 `protocol_caps.rs` 的 `fields::RUNTIME_CAPS`）；
/// 变了推 `host_capabilities_changed`，`data` 同形。
const RUNTIME_CAPS_FIELD: &str = "runtime_caps";
/// 截屏（`available` / `no_display` / `no_permission` / `unsupported`）。
pub const CAP_SCREEN_CAPTURE: &str = "screen_capture";
/// Agent 浏览器（`available` / `unavailable`）。
pub const CAP_AGENT_BROWSER: &str = "agent_browser";
/// 系统通知（`available` / `no_session`）。
pub const CAP_DESKTOP_NOTIFY: &str = "desktop_notify";
/// 用户自己开的标签页与内嵌浏览器的登录态（Q-262，`available` / `unavailable`）。
pub const CAP_BROWSER_USER_SESSION: &str = "browser_user_session";
/// 显示顺序固定。
pub const RUNTIME_CAP_FIELDS: [&str; 4] = [
    CAP_SCREEN_CAPTURE,
    CAP_AGENT_BROWSER,
    CAP_DESKTOP_NOTIFY,
    CAP_BROWSER_USER_SESSION,
];
/// 「现在能用」的取值（四项共用）。
pub const CAP_AVAILABLE: &str = "available";

/// 能力快照：(字段, 取值)，按 [`RUNTIME_CAP_FIELDS`] 的顺序；宿主没带的字段不收。
pub type RuntimeCaps = Vec<(&'static str, String)>;

/// 老宿主不带快照（或一个字段都没有）时为 `None`：界面上就不显示这几行。
pub fn parse_runtime_caps(snapshot: &Value) -> Option<RuntimeCaps> {
    let object = snapshot.as_object()?;
    let caps: RuntimeCaps = RUNTIME_CAP_FIELDS
        .iter()
        .filter_map(|field| {
            let value = object.get(*field)?.as_str()?;
            Some((*field, value.to_owned()))
        })
        .collect();
    (!caps.is_empty()).then_some(caps)
}

/// 最近一次 `hello` 或 `host_capabilities_changed` 带来的快照。
static RUNTIME_CAPS: std::sync::Mutex<Option<RuntimeCaps>> = std::sync::Mutex::new(None);

/// 记下 `hello` 应答里的快照（启动、断线重连后都走这里；老宿主没有就清掉）。
pub fn publish_hello_runtime_caps(hello: &Value) {
    publish_runtime_caps(&hello[HOST_FIELD][RUNTIME_CAPS_FIELD]);
}

/// 记下一份快照（`host_capabilities_changed` 的 `data`）。
pub fn publish_runtime_caps(snapshot: &Value) {
    let parsed = parse_runtime_caps(snapshot);
    *RUNTIME_CAPS.lock().unwrap_or_else(|e| e.into_inner()) = parsed;
}

/// 当前快照；宿主没报过为 `None`。
pub fn runtime_caps() -> Option<RuntimeCaps> {
    RUNTIME_CAPS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

/// 纯终端 git 与子代理分支（方案 C 支10a，宿主 `tui_bridge/protocol_git.rs` / `protocol_subagent.rs`）：
/// 必须明确列出才算有（[`HostInfo::lists`]）。`/git` 面板跟 `git.write` 走。
pub const GIT_WRITE: &str = "git.write";
/// 合并、中止合并、标记已解决。
pub const GIT_MERGE: &str = "git.merge";
/// 运行占用与分支工作树。
pub const GIT_WORKTREE: &str = "git.worktree";
/// `subagent.branch.*` 与 `subagent.integration.apply`（`/branches` 面板跟它走）。
pub const SUBAGENT_BRANCHES: &str = "subagent.branches";
/// `subagent.report.save`。
pub const SUBAGENT_REPORT_SAVE: &str = "subagent.report_save";

/// 数据找回与重置当前账号（方案 C 支5b，宿主 `tui_bridge/protocol_account_data.rs`）：必须明确列出
/// 才算有。`/recover` 跟 `data.recovery` 走（两种宿主都列）。
pub const DATA_RECOVERY: &str = "data.recovery";
/// `/reset-data` 跟它走（只有纯终端宿主列，图形版在设置页里重置）。
pub const ACCOUNT_RESET_DATA: &str = "account.reset_data";

/// 命令行接入（Q-316 / Q-318，桥 1.9.0）：字面值同宿主 `tui_bridge/host_caps.rs::CLI_CAPABILITIES`，
/// 两种宿主都列，必须明确列出才算有。`turn.outcome`（`turn_end` 带 `outcome` / `code`）不查能力：
/// 有字段就用，老宿主没有时 `headless/turn.rs` 按事件推断。
/// `turn.send` 认 `unattended` / `unattended_profile`（`stabledge exec` 没有它就不跑）。
pub const TURN_UNATTENDED: &str = "turn.unattended";
