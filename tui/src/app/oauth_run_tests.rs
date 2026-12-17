//! 终端前台跑登录命令：进哪一步、跑法打桩（断言传下去的就是宿主给的 `exec`）、跑完怎么收场。
//! 这里的 App 没有连接：复查、接着登录都会拿到「未连接」。

use std::ffi::OsString;
use std::io;
use std::path::PathBuf;
use std::process::{Command, ExitStatus};
use std::sync::mpsc;

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};

use super::*;
use crate::app::Screen;
use crate::bridge::Fallback;
use crate::protocol::host_info::HostInfo;
use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};
use crate::transcript::Block;

const THEME: Theme = Theme {
    depth: Depth::True,
    light: false,
    glyph_set: GlyphSet::Full,
    profile: RenderProfile {
        legacy: false,
        reduce_motion: true,
        wide_ambiguous: false,
    },
};

fn chat_app(capabilities: Value) -> App {
    let mut app = App::new(None, THEME, mpsc::channel(), Fallback::Fail);
    app.screen = Screen::Chat;
    app.host = HostInfo::parse(&json!({"host": {"capabilities": capabilities}}));
    app
}

/// 一定存在的绝对路径（测试程序自己）。
fn program() -> String {
    std::env::current_exe()
        .expect("current exe")
        .to_string_lossy()
        .into_owned()
}

fn reply(with_exec: bool) -> Value {
    let mut run =
        json!({ "program": "glab", "args": ["auth", "login"], "command_line": "glab auth login" });
    if with_exec {
        run["exec"] = json!({
            "program": program(),
            "args": ["auth", "login"],
            "env_remove": ["GITLAB_TOKEN"],
            "env": { "PATH": "/opt/bin" },
            "cwd": ""
        });
    }
    json!({ "run_yourself": run })
}

fn run_app(setup: bool) -> App {
    let mut app = chat_app(json!([CLI_LOGIN, CLI_LOGIN_SETUP, CLI_LOGIN_RUN_HERE]));
    let stage = app.run_stage(&reply(true), setup).expect("stage");
    let panel = OAuthPanel::new(Domain::Cli, "glab", "GitLab CLI", stage);
    app.overlay = Some(Overlay::OAuth(Box::new(panel)));
    app.capabilities = Some(Vec::new());
    app
}

fn step(app: &App) -> Option<&RunStep> {
    match &app.overlay {
        Some(Overlay::OAuth(panel)) => match &panel.stage {
            Stage::Run(step) => Some(step),
            _ => None,
        },
        _ => None,
    }
}

/// 记下要跑的命令，不起进程。
#[derive(Default)]
struct Stub {
    fail: bool,
    program: OsString,
    args: Vec<OsString>,
    envs: Vec<(OsString, Option<OsString>)>,
    cwd: Option<PathBuf>,
    runs: usize,
}

impl Foreground for Stub {
    fn run(&mut self, cmd: &mut Command) -> io::Result<ExitStatus> {
        self.runs += 1;
        self.program = cmd.get_program().to_owned();
        self.args = cmd.get_args().map(ToOwned::to_owned).collect();
        self.envs = cmd
            .get_envs()
            .map(|(k, v)| (k.to_owned(), v.map(ToOwned::to_owned)))
            .collect();
        self.cwd = cmd.get_current_dir().map(ToOwned::to_owned);
        if self.fail {
            return Err(io::Error::new(io::ErrorKind::NotFound, "no such file"));
        }
        Ok(ExitStatus::default())
    }
}

#[test]
fn stage_depends_on_exec_and_capability() {
    let app = chat_app(json!([CLI_LOGIN, CLI_LOGIN_RUN_HERE]));
    assert!(matches!(
        app.run_stage(&reply(true), false),
        Some(Stage::Run(step)) if step.exec.is_some() && !step.setup
    ));
    // 宿主没给 exec：登录照旧只显示命令；初始化仍进 Run（Enter 接着登录）。
    assert!(matches!(
        app.run_stage(&reply(false), false),
        Some(Stage::RunYourself { command_line }) if command_line == "glab auth login"
    ));
    assert!(matches!(
        app.run_stage(&reply(false), true),
        Some(Stage::Run(step)) if step.exec.is_none() && step.setup
    ));
    assert!(app.run_stage(&json!({ "flow_id": "f" }), false).is_none());
    // 宿主没列能力：给了 exec 也不在这里跑。
    let old = chat_app(json!([CLI_LOGIN]));
    assert!(matches!(
        old.run_stage(&reply(true), false),
        Some(Stage::RunYourself { .. })
    ));
}

#[test]
fn run_here_passes_the_exec_through() {
    let mut app = run_app(false);
    let mut stub = Stub::default();
    app.run_here_with(&mut stub);
    assert_eq!(stub.runs, 1);
    assert_eq!(stub.program, OsString::from(program()));
    assert_eq!(stub.args, [OsString::from("auth"), OsString::from("login")]);
    let upper: Vec<(String, Option<OsString>)> = stub
        .envs
        .iter()
        .map(|(k, v)| (k.to_string_lossy().to_uppercase(), v.clone()))
        .collect();
    assert!(upper.contains(&("GITLAB_TOKEN".to_owned(), None)));
    assert!(upper.contains(&("PATH".to_owned(), Some(OsString::from("/opt/bin")))));
    assert_eq!(stub.cwd, Some(std::env::temp_dir()));
    assert!(app.capabilities.is_none());
    // 复查没连上：留在浮层，说原因，可以再跑。
    let step = step(&app).expect("still open");
    assert_eq!(step.note, RunNote::NotYet);
    assert!(matches!(&app.overlay, Some(Overlay::OAuth(p)) if p.error.is_some()));
}

#[test]
fn failed_start_stays_and_shows_the_reason() {
    let mut app = run_app(false);
    let mut stub = Stub {
        fail: true,
        ..Stub::default()
    };
    app.run_here_with(&mut stub);
    let step = step(&app).expect("still open");
    assert!(matches!(&step.note, RunNote::Failed(reason) if reason.contains("no such file")));
    assert!(!step.can_run());
    // 再按 Enter 不再试，关掉。
    app.on_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE));
    assert!(app.overlay.is_none());
}

#[test]
fn setup_done_goes_on_to_login() {
    let mut app = run_app(true);
    let mut stub = Stub::default();
    app.run_here_with(&mut stub);
    assert_eq!(stub.runs, 1);
    // 接着发起登录：没连接，浮层收起、对话流里说原因。
    assert!(app.overlay.is_none());
    assert!(matches!(
        app.transcript.blocks.last(),
        Some(Block::Error { title, .. }) if title == &t(super::super::FAILED_TITLE_KEY)
    ));
}

#[test]
fn esc_on_run_closes_and_refetches() {
    let mut app = run_app(false);
    app.on_key(KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE));
    assert!(app.overlay.is_none());
    assert!(app.capabilities.is_none());
}

#[test]
fn slash_entry_tries_setup_only_for_cli() {
    // 不是 CLI：照旧走 begin_auth（没能力就提示不支持）。
    let mut app = chat_app(json!([CLI_LOGIN, CLI_LOGIN_SETUP]));
    app.slash_auth("plugin", "mail", "Mail");
    assert!(app.flash.is_some());
    assert!(app.transcript.blocks.is_empty());
    // CLI：先问初始化；没连接，失败收场、不留浮层。
    app.flash = None;
    app.slash_auth(KIND_CLI, "glab", "GitLab CLI");
    assert!(app.overlay.is_none());
    assert!(matches!(
        app.transcript.blocks.last(),
        Some(Block::Error { title, .. }) if title == &t(super::super::FAILED_TITLE_KEY)
    ));
}
