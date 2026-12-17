//! `stabledge acp`：IDE 的 Agent Client Protocol v1 适配（Q-316，对齐稿 v1.1 §3）。
//!
//! stdio 上一行一条 JSON-RPC（[`rpc`]）；IDE 发 `initialize` 后才连宿主（找宿主或拉起、握手，见
//! [`crate::headless::connect`]），之后 stdin 的行和宿主的推送进同一个通道，由一个主循环串行处理：
//! 请求当场答（`session/prompt` 等这一轮的 `turn_end` 再答），宿主的帧按 `stream_id` 找到会话翻成
//! `session/update`，审批卡、提问卡翻成反向请求（`session/request_permission`、`elicitation/create`）。
//!
//! 分工：[`schema`] 消息类型，[`init`] 初始化与登录，[`agent`] 会话方法，[`turns`] 一轮的收发，
//! [`cancel`] 取消与收尾，[`translate`] 桥 → ACP 的纯翻译，[`prompt`] 内容块 → `turn.send`，
//! [`session`] 会话状态、配置项与列表翻页。
//! stdout 只放 ACP 消息；说明写 stderr。令牌不出 [`crate::headless::connect`]。

mod agent;
mod cancel;
mod init;
mod prompt;
mod rpc;
mod schema;
mod session;
mod translate;
mod turns;

use std::io::{BufRead, Write};

use self::agent::Agent;
use self::rpc::{errors, Incoming, RpcError, Writer};
use self::schema::InitializeRequest;
use super::client::{HostFrame, Inbound};
use super::codes as exit;
use super::connect::{connect, ConnectError, Frontend};
use super::Package;
use crate::app_server::Launcher;
use crate::i18n::t;

/// ACP 方法名（schema `meta.json`）。
pub(crate) mod methods {
    pub const INITIALIZE: &str = "initialize";
    pub const AUTHENTICATE: &str = "authenticate";
    pub const SESSION_NEW: &str = "session/new";
    pub const SESSION_LOAD: &str = "session/load";
    pub const SESSION_RESUME: &str = "session/resume";
    pub const SESSION_CLOSE: &str = "session/close";
    pub const SESSION_LIST: &str = "session/list";
    pub const SESSION_SET_MODE: &str = "session/set_mode";
    pub const SESSION_SET_CONFIG_OPTION: &str = "session/set_config_option";
    pub const SESSION_PROMPT: &str = "session/prompt";
    pub const SESSION_CANCEL: &str = "session/cancel";
    pub const CANCEL_REQUEST: &str = "$/cancel_request";
    pub const SESSION_UPDATE: &str = "session/update";
    pub const REQUEST_PERMISSION: &str = "session/request_permission";
    pub const ELICITATION_CREATE: &str = "elicitation/create";
}

/// 主循环里的一件事：宿主的一行、IDE 的一行、或 IDE 关了 stdin。
#[derive(Debug)]
pub(crate) enum Event {
    Host(HostFrame),
    Line(String),
    StdinClosed,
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

/// 跑 ACP 适配，返回进程退出码（同 exec 的表：宿主起不来 3、中途断开 4、握手被拒 5，IDE 关了 stdin 为 0）。
pub fn run(launcher: Launcher, package: Package) -> i32 {
    let mut out = Writer::new(std::io::stdout());
    let Some((id, request)) = wait_initialize(&mut out) else {
        return exit::EXIT_SUCCESS;
    };
    let conn = match connect::<Event>(launcher, Frontend::Acp) {
        Ok(conn) => conn,
        Err(error) => return connect_failed(&mut out, &id, error),
    };
    spawn_stdin(conn.tx.clone());
    let mut agent = Agent::new(conn, out, package, request.client_capabilities);
    agent.answer_initialize(&id);
    let code = serve(&mut agent);
    agent.conn.client.close();
    code
}

/// 连宿主之前只认 `initialize`：别的请求回 -32600，通知忽略，坏行回 -32700。stdin 关了为 `None`。
fn wait_initialize<W: Write>(
    out: &mut Writer<W>,
) -> Option<(serde_json::Value, InitializeRequest)> {
    loop {
        let mut line = String::new();
        match std::io::stdin().read_line(&mut line) {
            Ok(0) | Err(_) => return None,
            Ok(_) => {}
        }
        if line.trim().is_empty() {
            continue;
        }
        match Incoming::parse(&line) {
            Err(id) => out.error(&id, &RpcError::new(errors::PARSE, t("tui:acp.parseError"))),
            Ok(Incoming::Request { id, method, params }) if method == methods::INITIALIZE => {
                match serde_json::from_value::<InitializeRequest>(params) {
                    Ok(request) => return Some((id, request)),
                    Err(error) => out.error(&id, &RpcError::invalid_params(error.to_string())),
                }
            }
            Ok(Incoming::Request { id, .. }) => {
                let error = RpcError::new(errors::INVALID_REQUEST, t("tui:acp.notInitialized"));
                out.error(&id, &error);
            }
            Ok(Incoming::Notification { .. } | Incoming::Response { .. }) => {}
        }
    }
}

fn connect_failed<W: Write>(
    out: &mut Writer<W>,
    id: &serde_json::Value,
    error: ConnectError,
) -> i32 {
    match error {
        ConnectError::Unavailable(detail) => {
            eprintln!("[acp] {detail}");
            let message = t("tui:bridge.appServerHostUnavailable");
            let error =
                RpcError::new(errors::INTERNAL, message).with_code(exit::HOST_UNAVAILABLE_CODE);
            out.error(id, &error);
            exit::EXIT_UNAVAILABLE
        }
        ConnectError::Rejected { code, message } => {
            out.error(
                id,
                &RpcError::new(errors::INTERNAL, message).with_code(&code),
            );
            exit::EXIT_REJECTED
        }
    }
}

/// stdin 的读线程：一行一件事，读完（IDE 关了管道）送 [`Event::StdinClosed`]。
fn spawn_stdin(tx: std::sync::mpsc::Sender<Event>) {
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else {
                break;
            };
            if line.trim().is_empty() {
                continue;
            }
            if tx.send(Event::Line(line)).is_err() {
                return;
            }
        }
        let _ = tx.send(Event::StdinClosed);
    });
}

/// 主循环：IDE 关了 stdin 退出码 0，宿主断开 4。
fn serve<W: Write>(agent: &mut Agent<W>) -> i32 {
    loop {
        let Some(event) = agent.conn.pump.next() else {
            return exit::EXIT_SUCCESS;
        };
        match event {
            Event::Line(line) => agent.on_line(&line),
            Event::StdinClosed => {
                agent.shutdown();
                return exit::EXIT_SUCCESS;
            }
            Event::Host(HostFrame::Closed { .. }) => {
                agent.host_lost();
                return exit::EXIT_LOST;
            }
            // `turn.approve` / `turn.answer` / `turn.abort` 不等应答。
            Event::Host(HostFrame::Reply { .. }) => {}
            Event::Host(HostFrame::Event { name, data }) => agent.on_host_event(&name, &data),
        }
    }
}
