//! 斜杠命令。命令表是单一来源：各模块在自己的文件里登记命令组（[`Group`]，汇总在 [`GROUPS`]），
//! `/help`、「/」浮层、F1 帮助都从摊平后的 [`COMMANDS`] 生成（设计稿 §4.1），分派也按组走。

use ratatui::text::Line;
use serde_json::{json, Value};

use crate::app::{App, Overlay, ThreadRef};
use crate::protocol::methods;
use crate::transcript::Block;

mod aliases;
mod issues_panels;
mod lookup;
mod registry;
mod sandbox;
mod settings;
mod sync_panels;
mod tasks;
mod views;
pub use aliases::localized_alias;
pub use lookup::{desc_text, find, known, visible};
pub use registry::{Command, Group, COMMANDS, GROUPS};

/// `/threads` 默认列多少条。
pub(crate) const DEFAULT_LIST: u64 = 15;
/// 进入对话时回显最近多少段历史。
pub(crate) const HISTORY_SEGMENTS: u64 = 60;
/// 思考强度档位（由低到高），`/think` 补全与模型浮层共用：档位名 → 显示名的语言键。
pub const EFFORTS: [(&str, &str); 5] = [
    ("low", "tui:chat.effort.low"),
    ("medium", "tui:chat.effort.medium"),
    ("high", "tui:chat.effort.high"),
    ("max", "tui:chat.effort.max"),
    ("default", "tui:chat.effort.default"),
];

/// 本文件里的几组通用命令共用：总是列，分派在 [`App::run_core`]。
const fn core(
    commands: &'static [Command],
    aliases: &'static [(&'static str, &'static str)],
) -> Group {
    Group {
        commands,
        aliases,
        visible: always_listed,
        run: App::run_core,
    }
}

fn always_listed(_: &str) -> Option<bool> {
    None
}

#[rustfmt::skip]
const CHAT: Group = core(&[
    Command { name: "new", aliases: &[], args: "tui:chat.command.new.args", desc: "tui:chat.command.new.desc" },
    Command { name: "threads", aliases: &["ls"], args: "tui:chat.command.threads.args", desc: "tui:chat.command.threads.desc" },
    Command { name: "use", aliases: &[], args: "tui:chat.command.use.args", desc: "tui:chat.command.use.desc" },
    Command { name: "window", aliases: &[], args: "", desc: "tui:chat.command.window.desc" },
    Command { name: "model", aliases: &[], args: "", desc: "tui:chat.command.model.desc" },
    Command { name: "think", aliases: &[], args: "tui:chat.command.think.args", desc: "tui:chat.command.think.desc" },
    Command { name: "mode", aliases: &[], args: "[lite|complex|chat|plan|task]", desc: "tui:mode.commandDesc" },
    Command { name: "changes", aliases: &[], args: "", desc: "tui:chat.command.changes.desc" },
], &[]);
#[rustfmt::skip]
const TURN: Group = core(&[
    Command { name: "abort", aliases: &["stop"], args: "", desc: "tui:chat.command.abort.desc" },
    Command { name: "focus", aliases: &[], args: "tui:focus.command.args", desc: "tui:focus.command.desc" },
], &[("focus", "tui:focus.command.alias")]);
#[rustfmt::skip]
const NAV: Group = core(&[
    Command { name: "workspaces", aliases: &["ws"], args: "", desc: "tui:chat.command.workspaces.desc" },
    Command { name: "open", aliases: &[], args: "tui:chat.command.open.args", desc: "tui:chat.command.open.desc" },
    Command { name: "home", aliases: &[], args: "tui:chat.command.home.args", desc: "tui:chat.command.home.desc" },
    Command { name: "whoami", aliases: &["status"], args: "[sandbox]", desc: "tui:chat.command.whoami.desc" },
    #[cfg(not(feature = "me"))] // StablEdge Me 没有账号：没有这两条。
    Command { name: "login", aliases: &[], args: "", desc: "tui:chat.command.login.desc" },
    #[cfg(not(feature = "me"))]
    Command { name: "logout", aliases: &[], args: "", desc: "tui:chat.command.logout.desc" },
    Command { name: "help", aliases: &["h", "?"], args: "", desc: "tui:chat.command.help.desc" },
    Command { name: "quit", aliases: &["exit", "q"], args: "", desc: "tui:chat.command.quit.desc" },
], &[]);
#[rustfmt::skip]
const SETTINGS: Group = core(&[
    Command { name: "settings", aliases: &[], args: "[section | shell | autostart | expand [on|off]]", desc: "tui:settings.command.desc" },
    Command { name: "diag", aliases: &[], args: "[bundle]", desc: "tui:diag.command.desc" },
], &[("settings", "tui:settings.command.alias"), ("diag", "tui:diag.command.alias")]);

fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// 档位：接受档位名（`low` 等）或当前语言的显示名。
pub fn parse_effort(text: &str) -> Option<&'static str> {
    EFFORTS
        .iter()
        .find(|(k, label)| *k == text || crate::i18n::t(label) == text)
        .map(|(k, _)| *k)
}

/// 档位的显示名（当前语言）；不认识的档位原样返回。
pub fn effort_label(key: &str) -> String {
    EFFORTS
        .iter()
        .find(|(k, _)| *k == key)
        .map_or_else(|| key.to_owned(), |(_, label)| crate::i18n::t(label))
}

impl App {
    pub fn run_command(&mut self, line: &str) {
        let (name, args) = line
            .split_once(char::is_whitespace)
            .map_or((line, ""), |(n, a)| (n, a.trim()));
        let Some(command) = find(name) else {
            return self.unknown_command(name);
        };
        if self.focus_blocks_command(command.name) {
            return;
        }
        let owner = GROUPS
            .iter()
            .find(|g| g.commands.iter().any(|c| c.name == command.name));
        if let Some(group) = owner {
            (group.run)(self, command.name, args);
        }
    }

    /// 本文件几组通用命令的分派（[`core`]）。
    fn run_core(&mut self, name: &str, args: &str) {
        match name {
            "help" => self.overlay = Some(Overlay::Help),
            #[cfg(not(feature = "me"))]
            "login" => {
                if self.turn.is_some() {
                    return self.flash(t!("tui:chat.busyTurn"));
                }
                let form = crate::team_gate::LoginForm::new(false, self.login_days.clone());
                self.screen = crate::app::Screen::login(form);
            }
            #[cfg(not(feature = "me"))]
            "logout" => self.logout(),
            "whoami" => self.whoami(args),
            "threads" => self.list_threads(args),
            "use" => self.use_thread(args),
            "new" => self.new_thread(args),
            "window" => self.open_window(),
            "workspaces" => self.list_workspaces(),
            "open" => self.open_workspace(args),
            "home" => self.set_home(args),
            "model" => self.open_model_picker(),
            "think" => self.set_think(args),
            "mode" => self.mode_command(args),
            "changes" => self.changes(),
            "abort" => self.abort_turn(),
            "focus" => self.focus_command(args),
            "quit" => self.quit = true,
            "settings" | "diag" => self.settings_command(name, args),
            _ => {}
        }
    }

    /// 认不出的命令。认得、只是宿主太旧没有这项能力的（`/manage`）单独说。
    fn unknown_command(&mut self, name: &str) {
        if known(name).is_some_and(|c| c.name == crate::manage::COMMAND) {
            return self.flash(t!("tui:manage.hostTooOld"));
        }
        self.flash(t!("tui:chat.command.unknown", name = name));
    }

    fn lines(&mut self, lines: Vec<Line<'static>>) {
        self.transcript.push(Block::Lines(lines));
    }

    fn whoami(&mut self, args: &str) {
        match self.call(methods::AUTH_STATUS, json!({})) {
            Ok(status) => {
                self.set_account(&status);
                let user = self.account.shown_name();
                let text = match self.account.company.as_str() {
                    _ if self.account.personal => t!("tui:chat.whoamiPersonal", user = user),
                    "" => t!("tui:chat.whoami", user = user),
                    c => t!("tui:chat.whoamiCompany", user = user, company = c),
                };
                self.notice(text);
                #[cfg(not(feature = "me"))]
                self.audit_notice_whoami();
            }
            Err(error) => self.fail(&error),
        }
        self.status_extras(args);
    }

    fn use_thread(&mut self, args: &str) {
        if self.turn.is_some() {
            return self.flash(t!("tui:chat.busyTurn"));
        }
        let picked = args
            .parse::<usize>()
            .ok()
            .and_then(|n| n.checked_sub(1))
            .and_then(|i| self.listed.get(i))
            .map(|t| ThreadRef {
                id: t.id.clone(),
                title: t.title.clone(),
                workspace: t.workspace.clone(),
            });
        let thread = match picked {
            Some(thread) => thread,
            None if args.starts_with("thread-") || crate::team_gate::is_office_thread(args) => {
                ThreadRef {
                    id: args.to_owned(),
                    title: String::new(),
                    workspace: None,
                }
            }
            None => return self.flash(t!("tui:chat.usage.use")),
        };
        let params = json!({ "thread_id": thread.id, "limit": HISTORY_SEGMENTS });
        match self.call(methods::THREADS_MESSAGES, params) {
            Ok(history) => {
                self.open_thread(thread, &history);
                self.refresh_model();
            }
            Err(error) => self.fail(&error),
        }
    }

    fn new_thread(&mut self, args: &str) {
        if self.turn.is_some() {
            return self.flash(t!("tui:chat.busyTurn"));
        }
        let (workspace, title) = match args.strip_prefix('@') {
            Some(rest) => rest
                .split_once(char::is_whitespace)
                .map_or((Some(rest), ""), |(w, t)| (Some(w), t.trim())),
            None => (None, args),
        };
        if self.create_thread(workspace, title) {
            self.reset_mode();
            self.transcript.clear();
            self.notice(t!("tui:chat.threadCreated"));
        }
    }

    fn open_workspace(&mut self, args: &str) {
        let (path, name) = args
            .split_once(" @")
            .map_or((args, None), |(p, n)| (p.trim(), Some(n.trim())));
        if path.is_empty() {
            return self.flash(t!("tui:chat.usage.open"));
        }
        let mut params = json!({ "path": path });
        if let Some(name) = name {
            params["name"] = Value::from(name);
        }
        match self.call(methods::WORKSPACES_OPEN, params) {
            Ok(row) => {
                self.refresh_workspaces();
                let uuid = s(&row, "uuid").to_owned();
                let (name, path) = (s(&row, "name"), s(&row, "path"));
                self.notice(t!("tui:chat.workspaceOpened", name = name, path = path));
                if self.create_thread(Some(&uuid), "") {
                    self.reset_mode();
                    self.transcript.clear();
                }
            }
            Err(error) => self.fail(&error),
        }
    }

    fn set_home(&mut self, args: &str) {
        if args.is_empty() {
            return self.flash(t!("tui:chat.usage.home"));
        }
        match self.call(methods::HOME_SET, json!({ "path": args })) {
            Ok(home) => self.notice(t!("tui:chat.homeSet", path = s(&home, "path"))),
            Err(error) => self.fail(&error),
        }
    }

    fn set_think(&mut self, args: &str) {
        let Some(effort) = parse_effort(args) else {
            return self.flash(t!("tui:chat.usage.think"));
        };
        self.set_model_and_effort(self.model.clone(), Some(effort.to_owned()));
    }
}

mod connect;
