//! CLI 初始化、终端类登录在终端前台跑（支6b C10、K-CLIINIT）：斜杠入口先问宿主有没有初始化步骤；
//! 浮层里按 Enter 暂停界面、在同一个终端前台跑宿主给的命令（`term::suspend`），回来后整屏重画，
//! 初始化跑完接着登录，登录跑完调 `cli.login.recheck` 复查。退出码不当判据，以复查为准。

use serde_json::{json, Value};

use super::super::{App, Overlay};
use crate::i18n::{t, tf};
use crate::oauth::{self, Domain, OAuthPanel, RunNote, RunStep, Stage};
use crate::protocol::host_info::{CLI_LOGIN, CLI_LOGIN_SETUP};
use crate::protocol::manage::codes::CLI_SETUP_UNAVAILABLE;
use crate::protocol::manage::{PARAM_STEP, STEP_SETUP};
use crate::protocol::methods::CLI_LOGIN_START;
use crate::protocol::oauth_login::caps::CLI_LOGIN_RUN_HERE;
use crate::protocol::oauth_login::methods::CLI_LOGIN_RECHECK;
use crate::protocol::oauth_login::{fields, Exec, Recheck};
use crate::slash::KIND_CLI;
use crate::term::suspend::{Foreground, Suspended};

/// 退出全屏后先打的一行。
const RUNNING_KEY: &str = "tui:oauth.runHere.running";
/// 复查登上了：`{{account}}`（宿主没给账号时用条目名）。
const DONE_KEY: &str = "tui:oauth.runHere.done";

impl App {
    /// 斜杠菜单里选了要授权 / 登录的一项。CLI 先发 `cli.login.start{step:"setup"}`：有初始化步骤就先显示
    /// （能跑就在这里跑），没有（`CLI_SETUP_UNAVAILABLE` 或应答里没有命令）就直接登录。
    /// 勘误 §B#3：只在这个入口做，`begin_auth` 不做（管理面板的「先初始化再登录」另有自己的一步）。
    pub(crate) fn slash_auth(&mut self, kind: &str, id: &str, name: &str) {
        let wants_setup =
            kind == KIND_CLI && self.host.has(CLI_LOGIN) && self.host.has(CLI_LOGIN_SETUP);
        if !wants_setup {
            return self.begin_auth(kind, id, name);
        }
        let params = json!({ fields::ENTRY_ID: id, PARAM_STEP: STEP_SETUP });
        match self.call(CLI_LOGIN_START, params) {
            Ok(reply) => match self.run_stage(&reply, true) {
                Some(stage) => {
                    let panel = OAuthPanel::new(Domain::Cli, id, name, stage);
                    self.overlay = Some(Overlay::OAuth(Box::new(panel)));
                }
                None => self.begin_auth(kind, id, name),
            },
            Err(e) if e.code == CLI_SETUP_UNAVAILABLE => self.begin_auth(kind, id, name),
            Err(e) => self.oauth_failed(&e),
        }
    }

    /// 终端类应答（带 `run_yourself`）进哪一步：能在这里跑、或这是初始化 → [`Stage::Run`]；
    /// 只能让用户自己去跑的登录 → [`Stage::RunYourself`]（同以前）。不是终端类时 `None`。
    pub(super) fn run_stage(&self, reply: &Value, setup: bool) -> Option<Stage> {
        let command_line = oauth::run_yourself(reply)?;
        let host_can = self.host.lists(CLI_LOGIN_RUN_HERE);
        let exec = oauth::runnable(Exec::of(reply), host_can, |path| path.is_file());
        if exec.is_none() && !setup {
            return Some(Stage::RunYourself { command_line });
        }
        Some(Stage::Run(Box::new(RunStep::new(
            command_line,
            exec,
            setup,
        ))))
    }

    /// Enter：暂停界面，在这个终端前台跑这一步的命令。
    pub(super) fn oauth_run_here(&mut self) {
        let mut foreground = Suspended {
            with_mouse: self.mouse,
            banner: t(RUNNING_KEY),
        };
        self.run_here_with(&mut foreground);
    }

    /// 跑法可换（单测打桩，不起真进程）。
    fn run_here_with(&mut self, foreground: &mut dyn Foreground) {
        let picked = self.oauth_panel().and_then(|panel| match &panel.stage {
            Stage::Run(step) if step.can_run() => Some((step.exec.clone()?, step.setup)),
            _ => None,
        });
        let Some((exec, setup)) = picked else {
            return;
        };
        let result = foreground.run(&mut oauth::run_command(&exec));
        // 回来了：备用屏是重新进的，整屏重画；CLI 自己改了登录态，能力目录作废。
        self.on_resize();
        self.capabilities = None;
        match result {
            Err(e) => self.run_note(RunNote::Failed(e.to_string())),
            Ok(_) if setup => self.oauth_begin(None),
            Ok(_) => self.oauth_recheck(),
        }
    }

    fn run_note(&mut self, note: RunNote) {
        if let Some(panel) = self.oauth_panel() {
            if let Stage::Run(step) = &mut panel.stage {
                step.note = note;
            }
        }
    }

    /// 跑完登录命令：问宿主登上了没有。登上了关浮层说一句；没有就留着，可以再跑或 Esc。
    fn oauth_recheck(&mut self) {
        let Some(target) = self.oauth_panel().map(|panel| panel.target.clone()) else {
            return;
        };
        let reply = self.call(CLI_LOGIN_RECHECK, json!({ fields::ENTRY_ID: target }));
        let Some(panel) = self.oauth_panel() else {
            return;
        };
        let error = match reply {
            Ok(v) => {
                let done = Recheck::parse(&v);
                if done.logged_in {
                    let account = match done.account {
                        a if a.is_empty() => panel.name.clone(),
                        a => a,
                    };
                    self.overlay = None;
                    return self.notice(tf(DONE_KEY, &[("account", &account)]));
                }
                None
            }
            Err(e) => Some(oauth::failure_text(&e)),
        };
        panel.error = error;
        if let Stage::Run(step) = &mut panel.stage {
            step.note = RunNote::NotYet;
        }
    }
}

#[cfg(test)]
#[path = "oauth_run_tests.rs"]
mod tests;
