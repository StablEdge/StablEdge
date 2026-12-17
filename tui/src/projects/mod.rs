//! 项目、已归档对话、全局搜索、SSH 主机与远端控制卡片动作（方案 C 支 9a：N3 / N4 / N5 / C9-remote / IM）。
//!
//! 业务都在宿主（图形版同一份主体），这里只管命令、参数和提示：
//! - `/search <词>`、`/archived …`、`/archive [序号|id]`：列出来的对话填进 `/use N` 用的列表（[`search`]）；
//! - `/project …`：改名、置顶、归档 / 恢复、删除、排序、联调组、重定位、登记远程项目（[`project`]、[`composite`]）；
//! - `/ssh …`：SSH 主机增删改、测试、信任指纹、浏览目录（[`ssh`]）；`/im …`：总开关、账号设置、凭据、重载、诊断（[`im`]）。
//!
//! 确认不留状态：第一次不带 `--confirm` 调，宿主回确认码和概要，本端把宿主的说明和「再输一遍哪条命令」提示出来；
//! 要照抄文字的（删项目、彻底删除对话）在 `--confirm` 后面跟上那段文字，宿主核对。
//! 凭据不进命令行（输入历史会留着）：弹掩码框输（[`secret`]，不回显、用完清零），脚本可以改用
//! `--secret-env 变量名` 从本进程的环境变量里读。

mod args;
mod composite;
mod im;
mod project;
mod search;
mod secret;
mod ssh;
mod view;

use args::Opts;
pub use secret::SecretPrompt;

use std::sync::atomic::{AtomicBool, Ordering};

use ratatui::text::Line;
use serde_json::{json, Value};

use crate::app::App;
use crate::commands::{Command, Group};
use crate::msg::RemoteError;
use crate::protocol::connect::control;
use crate::protocol::host_info::HostInfo;
use crate::protocol::projects::{capabilities, codes, fields, methods, params};
use crate::transcript::Block;

pub const SEARCH_COMMAND: &str = "search";
pub const ARCHIVED_COMMAND: &str = "archived";
pub const ARCHIVE_COMMAND: &str = "archive";
pub const PROJECT_COMMAND: &str = "project";
pub const SSH_COMMAND: &str = "ssh";
pub const IM_COMMAND: &str = "im";

const fn command(name: &'static str, args: &'static str, desc: &'static str) -> Command {
    Command {
        name,
        aliases: &[],
        args,
        desc,
    }
}

/// 命令表里的这一组（[`crate::commands::GROUPS`] 引用）；args / desc 存语言键。
pub const GROUP: Group = Group {
    commands: &[
        command(
            SEARCH_COMMAND,
            "tui:projects.command.search.args",
            "tui:projects.command.search.desc",
        ),
        command(
            ARCHIVED_COMMAND,
            "tui:projects.command.archived.args",
            "tui:projects.command.archived.desc",
        ),
        command(
            ARCHIVE_COMMAND,
            "tui:projects.command.archive.args",
            "tui:projects.command.archive.desc",
        ),
        command(
            PROJECT_COMMAND,
            "tui:projects.command.project.args",
            "tui:projects.command.project.desc",
        ),
        command(
            SSH_COMMAND,
            "tui:projects.command.ssh.args",
            "tui:projects.command.ssh.desc",
        ),
        command(
            IM_COMMAND,
            "tui:projects.command.im.args",
            "tui:projects.command.im.desc",
        ),
    ],
    aliases: &[
        (SEARCH_COMMAND, "tui:projects.command.search.alias"),
        (ARCHIVED_COMMAND, "tui:projects.command.archived.alias"),
        (ARCHIVE_COMMAND, "tui:projects.command.archive.alias"),
        (PROJECT_COMMAND, "tui:projects.command.project.alias"),
        (IM_COMMAND, "tui:projects.command.im.alias"),
    ],
    visible: command_visible,
    run: App::projects_command,
};

/// 命令表没有 App 可问：连上（重连）时把宿主有没有对应能力记在这里。
static SEARCH_ON: AtomicBool = AtomicBool::new(false);
static ARCHIVE_ON: AtomicBool = AtomicBool::new(false);
static MANAGE_ON: AtomicBool = AtomicBool::new(false);
static RELOCATE_ON: AtomicBool = AtomicBool::new(false);
static REMOTE_ON: AtomicBool = AtomicBool::new(false);
static CONTROL_ON: AtomicBool = AtomicBool::new(false);

fn flag(name: &str) -> Option<&'static AtomicBool> {
    match name {
        SEARCH_COMMAND => Some(&SEARCH_ON),
        ARCHIVED_COMMAND | ARCHIVE_COMMAND => Some(&ARCHIVE_ON),
        PROJECT_COMMAND => Some(&MANAGE_ON),
        SSH_COMMAND => Some(&REMOTE_ON),
        IM_COMMAND => Some(&CONTROL_ON),
        _ => None,
    }
}

/// 记下宿主报的能力（`apply_hello` 调）。
pub fn publish_available(host: &HostInfo) {
    for (on, capability) in [
        (&SEARCH_ON, capabilities::SEARCH),
        (&ARCHIVE_ON, capabilities::ARCHIVE),
        (&MANAGE_ON, capabilities::MANAGE),
        (&RELOCATE_ON, capabilities::RELOCATE),
        (&REMOTE_ON, capabilities::REMOTE),
        (&CONTROL_ON, control::CAPABILITY),
    ] {
        on.store(host.lists(capability), Ordering::Relaxed);
    }
}

/// 这条命令现在列不列；不是本组命令时 `None`。
pub fn command_visible(name: &str) -> Option<bool> {
    flag(name).map(|on| on.load(Ordering::Relaxed))
}

/// `/project relocate` 要另一项能力（老宿主可能有项目管理、没有重定位）。
fn relocate_available() -> bool {
    RELOCATE_ON.load(Ordering::Relaxed)
}

/// `/project remote` 要 SSH 主机能力。
fn remote_available() -> bool {
    REMOTE_ON.load(Ordering::Relaxed)
}

impl App {
    /// 本组命令的分派（`commands::run_command` 交过来）。宿主没列能力时只提示升级。
    pub fn projects_command(&mut self, name: &str, args: &str) {
        if command_visible(name) != Some(true) {
            return self.flash(crate::i18n::t("tui:threads.needUpgrade"));
        }
        let opts = Opts::parse(args);
        match name {
            SEARCH_COMMAND => self.search_command(args),
            ARCHIVED_COMMAND => self.archived_command(&opts),
            ARCHIVE_COMMAND => self.archive_thread_command(&opts),
            PROJECT_COMMAND => self.project_command(&opts),
            SSH_COMMAND => self.ssh_command(&opts),
            _ => self.im_command(&opts),
        }
    }

    /// 第一次没带确认、或照抄的文字不对：把宿主的说明和「再输哪条命令」提示出来；别的错照常报，
    /// 要删的是终端当前所在的项目时再说一句怎么办。
    fn ask_confirm(&mut self, error: &RemoteError, again: &str) {
        match error.code.as_str() {
            codes::CONFIRM_REQUIRED | codes::CONFIRM_TEXT_MISMATCH => {
                self.warn(error.to_string());
                self.notice(t!("tui:projects.confirmHint", command = again));
            }
            codes::WORKSPACE_IN_USE => {
                self.fail(error);
                self.notice(t!("tui:projects.leaveFirst"));
            }
            _ => self.fail(error),
        }
    }

    fn push_lines(&mut self, lines: Vec<Line<'static>>) {
        self.transcript.push(Block::Lines(lines));
    }

    /// 全部项目（含已归档的），顺序同侧栏；`/project` 的序号按这张表数。
    fn project_rows(&mut self) -> Option<Vec<Value>> {
        let params = json!({ (params::INCLUDE_ARCHIVED): true });
        match self.call(crate::protocol::methods::WORKSPACES_LIST, params) {
            Ok(Value::Array(rows)) => Some(rows),
            Ok(_) => Some(Vec::new()),
            Err(error) => {
                self.fail(&error);
                None
            }
        }
    }

    /// 参数指的项目：序号、`@名字`、名字或 uuid；找不到就提示（返回 `None`）。
    fn project_ref(&mut self, token: &str) -> Option<Value> {
        let rows = self.project_rows()?;
        let found = args::pick(&rows, token, params::UUID).cloned();
        if found.is_none() {
            self.flash(t!("tui:projects.notFound", name = token));
        }
        found
    }

    /// 已登记的 SSH 主机，顺序同图形版列表；`/ssh` 的序号按这张表数。
    fn host_rows(&mut self) -> Option<Vec<Value>> {
        match self.call(methods::REMOTE_HOSTS_LIST, json!({})) {
            Ok(reply) => Some(
                reply
                    .get(fields::HOSTS)
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default(),
            ),
            Err(error) => {
                self.fail(&error);
                None
            }
        }
    }

    /// 参数指的主机：序号、名字或 id。
    fn host_ref(&mut self, token: &str) -> Option<Value> {
        let rows = self.host_rows()?;
        let found = args::pick(&rows, token, params::ID).cloned();
        if found.is_none() {
            self.flash(t!("tui:projects.ssh.notFound", name = token));
        }
        found
    }
}

/// 确认卡里要照抄的文字；照抄错了时宿主在说明参数 `expected` 里给（都没有时空串）。
fn confirm_text(error: &RemoteError) -> String {
    let card = args::text(&error.extra, fields::CONFIRM_TEXT);
    if !card.is_empty() {
        return card.to_owned();
    }
    error
        .params
        .iter()
        .find(|(name, _)| name == EXPECTED_PARAM)
        .map(|(_, value)| value.clone())
        .unwrap_or_default()
}

/// 照抄不对（`CONFIRM_TEXT_MISMATCH`）时说明里那段文字的参数名。
const EXPECTED_PARAM: &str = "expected";

#[cfg(test)]
#[path = "projects_tests.rs"]
mod tests;
