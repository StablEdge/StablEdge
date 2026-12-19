//! 连宿主：复用 GUI 壳转发器的找宿主、拉起锁、等桥和带令牌握手（[`crate::app_server`]），只是
//! `hello` 由这里拼（`client_protocol_version` 1.8.0、`client_info` 报 acp / exec），握手成功后
//! 不逐行转发，而是交给 [`super::client`] 的读线程和写一侧。
//!
//! 令牌只在 [`handshake`] 里从桥文件读出、填进那一行 `hello`、写完清零；不出这个进程，
//! 不进 stdout、JSONL、ACP 消息和日志。桥文件路径用 storage-locator 的数据根目录名（同包宿主同源）。

use std::sync::mpsc::{self, Sender};
use std::time::Instant;

use serde_json::{json, Value};

use super::client::{spawn_reader, CallError, HostClient, Inbound, Pump};
use crate::app_server::{handshake, launch_fn, BridgeHost, Handshake, Launcher, Timing};
use crate::bridge::bridge_file_path_named;
use crate::handshake::{apply_ui_locale, flavor_mismatch, unsupported_me_host};
use crate::headless::codes::FLAVOR_MISMATCH_CODE;
use crate::protocol::methods;
use crate::startup::{RESTORE_FAILED, RESTORE_FIELD, RESTORE_NOTHING, RESTORE_POLL, RESTORE_WAIT};

/// 无界面前端说的桥协议版本：GUI 壳协议 v1 的核心集（桥协议 1.8.0 起）。
pub const CLIENT_PROTOCOL_VERSION: &str = "1.8.0";
const CLIENT_VERSION_PARAM: &str = "client_protocol_version";
const CLIENT_INFO_PARAM: &str = "client_info";
const ERROR_FIELD: &str = "error";
const RESULT_FIELD: &str = "result";
const CODE_FIELD: &str = "code";
const MESSAGE_FIELD: &str = "message";
const HOST_FIELD: &str = "host";
const CAPABILITIES_FIELD: &str = "capabilities";
const AUTH_FIELD: &str = "auth";
const LOGGED_IN_FIELD: &str = "logged_in";
const PRINCIPAL_KIND_FIELD: &str = "principal_kind";
const PRINCIPAL_ENTERPRISE: &str = "enterprise";
/// 图形主程序的文件名（不带扩展名）和只进托盘的启动参数（宿主 `AUTOSTART_ARG` 同值）。
/// Windows：小程序在 `<安装目录>\bin`，主程序在上一级。Linux（Q-321 甲）：主程序是同目录的
/// `stabledge-desktop`（`/usr/bin/stabledge` 是小程序自己）。
#[cfg(windows)]
const GUI_PROGRAM: &str = crate::flavor::HOST_EXE_STEM;
#[cfg(not(windows))]
const GUI_PROGRAM: &str = crate::flavor::PACKAGED_GUI_PROGRAM;
/// 主程序相对小程序所在目录往上几级。
const GUI_PROGRAM_LEVELS_UP: usize = if cfg!(windows) { 1 } else { 0 };
const GUI_AUTOSTART_ARG: &str = "--autostart";

/// 哪个前端在连（`hello.client_info.name`，宿主日志和多连接排查用）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Frontend {
    Acp,
    Exec,
}

impl Frontend {
    pub fn client_name(self) -> &'static str {
        match self {
            Self::Acp => "stabledge-acp",
            Self::Exec => "stabledge-exec",
        }
    }
}

/// 连不上的两种：宿主起不来 / 连不上（退出码 3），握手被拒（版本、令牌，退出码 5）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ConnectError {
    /// 说明只进 stderr 日志（不含令牌和端口以外的东西）。
    Unavailable(String),
    Rejected {
        code: String,
        message: String,
    },
}

/// 连上了：写一侧、读一侧（调用方的通道）和 `hello` 的结果。
pub struct Connection<T> {
    pub client: HostClient,
    pub pump: Pump<T>,
    pub hello: Value,
    /// 调用方往同一通道里塞自己的东西（stdin 行、Ctrl+C）用。
    pub tx: Sender<T>,
}

impl<T: Inbound> Connection<T> {
    /// 发请求并等应答（见 [`Pump::call`]）。
    pub fn call(
        &mut self,
        method: &str,
        params: Value,
        deadline: Option<Instant>,
    ) -> Result<Value, CallError> {
        self.pump.call(&mut self.client, method, params, deadline)
    }

    /// `hello.host.capabilities` 里有没有这一项。
    pub fn has_capability(&self, capability: &str) -> bool {
        self.hello[HOST_FIELD][CAPABILITIES_FIELD]
            .as_array()
            .is_some_and(|list| list.iter().any(|item| item.as_str() == Some(capability)))
    }

    /// `hello.auth`（同 `auth.status`）。
    pub fn auth(&self) -> &Value {
        &self.hello[AUTH_FIELD]
    }

    /// 宿主没登录、又可能还在恢复上次登录时等它恢复完，口径同交互式启动（`crate::startup`）：
    /// `restore` 是 `none` / `failed` 就不等，否则每 [`RESTORE_POLL`] 查一次 `auth.status`，最多
    /// [`RESTORE_WAIT`]，不超过 `deadline`。冷启动的宿主要 2～3 秒才恢复完，不等就会误报「没登录」。
    /// 查到的登录态写回 `hello.auth`；返回最后是不是已登录。
    pub fn wait_restore(&mut self, deadline: Option<Instant>) -> bool {
        let limit = Instant::now() + RESTORE_WAIT;
        let limit = deadline.map_or(limit, |deadline| deadline.min(limit));
        while !restore_settled(self.auth()) && Instant::now() < limit {
            std::thread::sleep(RESTORE_POLL);
            match self.call(methods::AUTH_STATUS, json!({}), Some(limit)) {
                Ok(now) => self.hello[AUTH_FIELD] = now,
                Err(_) => break,
            }
        }
        logged_in(self.auth())
    }
}

/// 不用再等登录恢复了：已登录，或宿主报了「没有可恢复的会话」/「恢复失败」。
/// 老宿主不带 `restore`，按「可能还在恢复」等。
fn restore_settled(auth: &Value) -> bool {
    logged_in(auth)
        || matches!(
            auth.get(RESTORE_FIELD).and_then(Value::as_str),
            Some(RESTORE_NOTHING | RESTORE_FAILED)
        )
}

/// 登录态里是不是已登录（`auth.status` / `hello.auth` / `auth_changed` 同形）。
pub fn logged_in(auth: &Value) -> bool {
    auth[LOGGED_IN_FIELD].as_bool() == Some(true)
}

/// 可以开始对话了吗：宿主没有账号登录（能力位 `account_login` 为 false，Me）时不看登录态，
/// 否则要已登录。exec / acp 进对话前都用它，不直接用 [`logged_in`]。
pub fn session_ready(auth: &Value) -> bool {
    !crate::flavor::account_login() || logged_in(auth)
}

/// 已登录时的身份种类（`personal` / `enterprise`，桥协议 1.9.0 起）；老宿主不带按企业。
pub fn principal_kind(auth: &Value) -> Option<&str> {
    if !logged_in(auth) {
        return None;
    }
    Some(
        auth[PRINCIPAL_KIND_FIELD]
            .as_str()
            .unwrap_or(PRINCIPAL_ENTERPRISE),
    )
}

/// 图形包里的小程序怎么拉起宿主：找图形主程序（位置见 [`GUI_PROGRAM`]），带 `--autostart`
/// （只驻留托盘、不弹主窗口，同图形版 `--app-server`）。找不到时不拉起。
pub fn gui_launcher() -> Launcher {
    let program = std::env::current_exe().ok().and_then(|exe| {
        let dir = exe.parent()?.ancestors().nth(GUI_PROGRAM_LEVELS_UP)?;
        let path = dir.join(format!("{GUI_PROGRAM}{}", std::env::consts::EXE_SUFFIX));
        path.is_file().then_some(path)
    });
    match program {
        Some(path) => Launcher::Program {
            path,
            args: vec![GUI_AUTOSTART_ARG.into()],
        },
        None => Launcher::Never,
    }
}

/// 拼 `hello`（不带令牌，握手时填）。
pub fn hello_request(frontend: Frontend, version: &str) -> Value {
    json!({
        "id": 0,
        "method": methods::HELLO,
        "params": {
            CLIENT_VERSION_PARAM: CLIENT_PROTOCOL_VERSION,
            CLIENT_INFO_PARAM: { "name": frontend.client_name(), "version": version },
        },
    })
}

/// 找到或拉起宿主、握手，起读线程。
pub fn connect<T>(launcher: Launcher, frontend: Frontend) -> Result<Connection<T>, ConnectError>
where
    T: Inbound + Send + 'static,
{
    let spawn = launcher != Launcher::Never;
    let launch = spawn.then(|| launch_fn(launcher));
    let path = bridge_file_path_named(stabledge_storage_locator::DATA_DIR_NAME);
    let mut host = BridgeHost::new(path, launch, Timing::REAL);
    let hello = hello_request(frontend, crate::version::app_version());
    match handshake(&mut host, &hello) {
        Handshake::Unavailable(detail) => Err(ConnectError::Unavailable(detail)),
        Handshake::Rejected { reply, code } => Err(ConnectError::Rejected {
            message: error_message(&reply),
            code,
        }),
        Handshake::Ready { reader, reply } => {
            let result = serde_json::from_slice::<Value>(&reply)
                .ok()
                .and_then(|mut value| value.get_mut(RESULT_FIELD).map(Value::take))
                .unwrap_or(Value::Null);
            apply_ui_locale(&result);
            // Me 连上了不够当终端版宿主的旧图形版：同样算不配套（exec / acp 不自动换宿主）。
            if let Some(message) = flavor_mismatch(&result).or_else(|| unsupported_me_host(&result))
            {
                return Err(ConnectError::Rejected {
                    code: FLAVOR_MISMATCH_CODE.to_owned(),
                    message,
                });
            }
            crate::flavor::remember(&result);
            let writer = reader
                .get_ref()
                .try_clone()
                .map_err(|error| ConnectError::Unavailable(error.to_string()))?;
            let (tx, rx) = mpsc::channel();
            spawn_reader(reader, tx.clone());
            Ok(Connection {
                client: HostClient::new(writer),
                pump: Pump::new(rx),
                hello: result,
                tx,
            })
        }
    }
}

/// 被拒那一行里宿主给的说明（取不到为空，调用方按码给自己的文案）。
fn error_message(reply: &[u8]) -> String {
    serde_json::from_slice::<Value>(reply)
        .ok()
        .and_then(|value| {
            value
                .get(ERROR_FIELD)
                .and_then(|error| error.get(MESSAGE_FIELD).or_else(|| error.get(CODE_FIELD)))
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .unwrap_or_default()
}
