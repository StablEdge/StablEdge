//! `stabledge exec`：一次性命令行（Q-318，对齐稿 v1.1 §4）。问一句、等这一轮结束、按 `--output` 输出、
//! 按 §4.4 的表退出。一律按无人值守跑（宿主补丁 G3：`turn.send.unattended`），审批卡和提问由 sidecar
//! 按「命令行无人值守权限」当场裁决，exec 不会挂在审批卡上；宿主太旧（没有 `turn.unattended`）时
//! 直接退出码 5，不在客户端代答审批卡。

mod args;
mod output;
mod wait;

use std::io::{IsTerminal, Read};
use std::path::Path;
use std::sync::mpsc::Sender;
use std::time::Instant;

use serde_json::{json, Map, Value};

use self::args::{ExecArgs, Parsed, Question};
use self::output::{End, Output, Start};
use super::client::{CallError, HostFrame, Inbound};
use super::codes::{self as exit, classify, exit_for};
use super::connect::{connect, session_ready, ConnectError, Connection, Frontend};
use super::threads::{self, Place};
use super::Package;
use crate::app_server::Launcher;
use crate::i18n::t;
use crate::protocol::host_info::TURN_UNATTENDED;
use crate::protocol::methods;

/// `exec` 主循环里的一件事：宿主的一行，或 Ctrl+C。
#[derive(Debug)]
pub(crate) enum Event {
    Host(HostFrame),
    /// 只有开了 `ctrlc`（`client-bin` / `cli-bin`）才有人造；宿主 crate 只开 `host-i18n`，那里用不到。
    #[cfg_attr(not(feature = "ctrlc"), allow(dead_code))]
    Interrupt,
}

impl Inbound for Event {
    fn from_host(frame: HostFrame) -> Self {
        Self::Host(frame)
    }

    fn into_host(self) -> Result<HostFrame, Self> {
        match self {
            Self::Host(frame) => Ok(frame),
            other => Err(other),
        }
    }
}

/// `turn.send` 的应答和参数里用到的字段。
mod fields {
    pub const THREAD_ID: &str = "thread_id";
    pub const TEXT: &str = "text";
    pub const MODE: &str = "mode";
    pub const MODEL: &str = "model";
    pub const EFFORT: &str = "effort";
    pub const ATTACHMENTS: &str = "attachments";
    pub const PATH: &str = "path";
    pub const UNATTENDED: &str = "unattended";
    pub const UNATTENDED_PROFILE: &str = "unattended_profile";
    pub const STREAM_ID: &str = "stream_id";
}

/// 跑 `exec`（`args` 是 `exec` 之后的参数），返回退出码。`launcher` 由入口按包给（`--no-spawn` 改成不拉起）。
pub fn run(args: &[String], launcher: Launcher, package: Package) -> i32 {
    let parsed = match args::parse(args, std::io::stdin().is_terminal()) {
        Ok(Parsed::Help) => {
            print_help();
            return exit::EXIT_SUCCESS;
        }
        Ok(Parsed::Run(parsed)) => *parsed,
        Err(error) => {
            eprintln!("{}", t!(error.key, value = error.value.as_str()));
            eprintln!("{}", args::usage(&super::program::invoked()));
            return exit::EXIT_USAGE;
        }
    };
    let live = parsed.format == args::Format::Text && std::io::stdout().is_terminal();
    let mut out = Output::new(
        parsed.format,
        parsed.verbose,
        live,
        std::io::stdout().lock(),
        std::io::stderr(),
    );
    let started = Instant::now();
    let Some(text) = question_text(&parsed.question) else {
        let message = t("tui:exec.arg.missingQuestion");
        out.end(&End::failed(exit::USAGE_CODE, &message, 0));
        return exit::EXIT_USAGE;
    };
    let launcher = if parsed.no_spawn {
        Launcher::Never
    } else {
        launcher
    };
    let mut conn = match connect::<Event>(launcher, Frontend::Exec) {
        Ok(conn) => conn,
        Err(error) => return connect_failed(&mut out, error, started),
    };
    on_interrupt(conn.tx.clone());
    let code = prepare_and_run(&mut conn, &mut out, &parsed, text, package, started);
    conn.client.close();
    code
}

/// 用法里的命令名按 argv[0] 取：图形包是 `se`（或旧名别名），纯终端包是用户启动它用的名字。
fn print_help() {
    println!("{}", args::usage(&super::program::invoked()));
    println!("  {}", t("tui:exec.help.about"));
    for (flag, key) in args::OPTION_HELP {
        println!("  {flag}  {}", t(key));
    }
}

/// 问题正文：`Text` 原样，`Stdin` 读完；读不出或全是空白时 `None`。
fn question_text(question: &Question) -> Option<String> {
    let text = match question {
        Question::Text(text) => text.clone(),
        Question::Stdin => {
            let mut buf = String::new();
            std::io::stdin().read_to_string(&mut buf).ok()?;
            buf
        }
    };
    (!text.trim().is_empty()).then_some(text)
}

fn elapsed_ms(started: Instant) -> u64 {
    u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX)
}

fn connect_failed<O: std::io::Write, E: std::io::Write>(
    out: &mut Output<O, E>,
    error: ConnectError,
    started: Instant,
) -> i32 {
    let ms = elapsed_ms(started);
    match error {
        ConnectError::Unavailable(detail) => {
            out.note(&format!("[exec] {detail}"));
            let message = t("tui:bridge.appServerHostUnavailable");
            out.end(&End::failed(exit::HOST_UNAVAILABLE_CODE, &message, ms));
            exit::EXIT_UNAVAILABLE
        }
        ConnectError::Rejected { code, message } => {
            out.end(&End::failed(&code, &message, ms));
            exit::EXIT_REJECTED
        }
    }
}

/// 登录、能力位、对话、发送，然后等这一轮结束。
fn prepare_and_run<O: std::io::Write, E: std::io::Write>(
    conn: &mut Connection<Event>,
    out: &mut Output<O, E>,
    parsed: &ExecArgs,
    text: String,
    package: Package,
    started: Instant,
) -> i32 {
    // 不要登录的（Me）或已登录的直接进；否则等宿主恢复完上次的登录再判。
    if !session_ready(conn.auth())
        && !conn.wait_restore(parsed.timeout.map(|timeout| started + timeout))
    {
        let message = t(login_hint(package));
        out.end(&End::failed(
            exit::NOT_LOGGED_IN_CODE,
            &message,
            elapsed_ms(started),
        ));
        return exit::EXIT_AUTH;
    }
    if !conn.has_capability(TURN_UNATTENDED) {
        let message = t!("tui:exec.capabilityMissing", capability = TURN_UNATTENDED);
        out.end(&End::failed(
            exit::CAPABILITY_MISSING_CODE,
            &message,
            elapsed_ms(started),
        ));
        return exit::EXIT_REJECTED;
    }
    let deadline = parsed.timeout.map(|timeout| started + timeout);
    let thread_id = match &parsed.thread {
        Some(thread_id) => {
            if parsed.cwd.is_some() {
                out.note(&t("tui:exec.cwdIgnored"));
            }
            thread_id.clone()
        }
        None => {
            let here = std::env::current_dir().unwrap_or_default();
            let place = match &parsed.cwd {
                Some(dir) => Place::Register(dir),
                None => Place::IfRegistered(&here),
            };
            match threads::create(conn, place, deadline) {
                Ok(created) => created.thread_id,
                Err(error) => return call_failed(out, error, started),
            }
        }
    };
    let params = send_params(parsed, &thread_id, text);
    let reply = match conn.call(methods::TURN_SEND, params, deadline) {
        Ok(reply) => reply,
        Err(error) => return call_failed(out, error, started),
    };
    let start = start_of(&reply, parsed, thread_id);
    if let (Some(requested), Some(actual)) = (&parsed.profile, &start.profile) {
        if args::wider_than(requested, actual) {
            out.note(&t!("tui:exec.profileLowered", profile = actual.as_str()));
        }
    }
    let stream_id = start.stream_id.clone();
    out.start(start);
    wait::run(conn, out, &stream_id, deadline, started)
}

fn login_hint(package: Package) -> &'static str {
    match package {
        Package::Terminal => "tui:exec.loginTerminal",
        Package::Gui => "tui:exec.loginGui",
    }
}

fn send_params(parsed: &ExecArgs, thread_id: &str, text: String) -> Value {
    let mut params = Map::new();
    params.insert(fields::THREAD_ID.into(), json!(thread_id));
    params.insert(fields::TEXT.into(), json!(text));
    params.insert(fields::MODE.into(), json!(parsed.mode));
    params.insert(fields::UNATTENDED.into(), json!(true));
    let optional = [
        (fields::MODEL, &parsed.model),
        (fields::EFFORT, &parsed.effort),
        (fields::UNATTENDED_PROFILE, &parsed.profile),
    ];
    for (key, value) in optional {
        if let Some(value) = value {
            params.insert(key.into(), json!(value));
        }
    }
    if !parsed.images.is_empty() {
        let images: Vec<Value> = parsed
            .images
            .iter()
            .map(|path| json!({ fields::PATH: absolute_text(path) }))
            .collect();
        params.insert(fields::ATTACHMENTS.into(), Value::Array(images));
    }
    Value::Object(params)
}

fn absolute_text(path: &Path) -> String {
    threads::absolute(path).to_string_lossy().into_owned()
}

fn start_of(reply: &Value, parsed: &ExecArgs, thread_id: String) -> Start {
    let field = |key: &str| reply.get(key).and_then(Value::as_str).map(str::to_owned);
    Start {
        thread_id: field(fields::THREAD_ID).unwrap_or(thread_id),
        stream_id: field(fields::STREAM_ID).unwrap_or_default(),
        mode: field(fields::MODE).unwrap_or_else(|| parsed.mode.clone()),
        model: field(fields::MODEL).unwrap_or_default(),
        profile: field(fields::UNATTENDED_PROFILE),
    }
}

/// 起一轮之前的调用失败：按原码给退出码。
fn call_failed<O: std::io::Write, E: std::io::Write>(
    out: &mut Output<O, E>,
    error: CallError,
    started: Instant,
) -> i32 {
    let ms = elapsed_ms(started);
    match error {
        CallError::Remote(remote) => {
            let message = remote.to_string();
            out.end(&End::failed(&remote.code, &message, ms));
            exit_for(classify(&remote.code))
        }
        CallError::Lost { .. } => {
            let message = t("tui:exec.hostLost");
            out.end(&End::failed(exit::HOST_LOST_CODE, &message, ms));
            exit::EXIT_LOST
        }
        CallError::Timeout => {
            let message = t("tui:exec.timedOut");
            out.end(&End::failed(exit::TIMEOUT_CODE, &message, ms));
            exit::EXIT_TIMEOUT
        }
    }
}

/// Ctrl+C 送进主循环（`ctrlc` 只由 `client-bin` / `cli-bin` 打开；库单测里不装）。
#[cfg(feature = "ctrlc")]
fn on_interrupt(tx: Sender<Event>) {
    let _ = ctrlc::set_handler(move || {
        let _ = tx.send(Event::Interrupt);
    });
}

#[cfg(not(feature = "ctrlc"))]
fn on_interrupt(_tx: Sender<Event>) {}
