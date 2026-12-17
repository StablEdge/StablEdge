//! 连宿主：读桥文件、连回环端口、发 `hello`；连不上就拉起独立宿主再等（找哪个、怎么起见 [`spawn`]）。
//!
//! 连上之后一条读线程把宿主发来的每一行拆成 [`Msg::Reply`] / [`Msg::Event`] 送进主循环；
//! 写请求在主线程直接写（每行一次 `write_all`，宿主那边按行读）。敏感方法（带密钥、桥 token）写完把
//! 序列化缓冲和 `params` 一起清零（K-ZERO，表在 [`crate::protocol::secret_methods`]）。

use std::io::{BufRead, BufReader, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::Child;
use std::sync::mpsc::Sender;
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{json, Value};

use crate::handshake::{apply_ui_locale, hello_request, incompatible, Failure};
use crate::i18n::t;
use crate::msg::{string_pairs, Msg, RemoteError};
use crate::protocol::{secret_methods, BRIDGE_FILE, BRIDGE_FILE_VERSION};

mod call_once;
mod frame;
pub mod log_bundle;
mod me_host;
mod spawn;
mod spawn_backoff;
mod stop;
pub use call_once::OnceError;
pub(crate) use spawn::{
    bundled_host_exe, host_exe, self_check_command, spawn_detached, spawn_host,
    terminal_host_display_name, HostExe,
};
pub use spawn::{poll_spawned, EarlyExit};
pub use spawn_backoff::{exhausted_text, respawn_due, Backoff, Next};
pub use stop::{bye_text, stop_host, stop_host_help, STOP_HOST_ARG};

/// 与宿主 `storage::data_root` 同一组名字：e2e 覆盖目录、数据根目录名（按形态取自 [`crate::flavor`]）。
/// 数据根目录名也是 Windows Terminal fragment 的渠道名（`term::wt_profile::CHANNEL`）。
pub(crate) const E2E_DATA_DIR_ENV: &str = "STABLEDGE_E2E_DATA_DIR";
pub(crate) use crate::flavor::DATA_DIR_NAME;
/// 直接指定桥文件（内部版等改了数据根目录名的形态用）。
const BRIDGE_FILE_ENV: &str = "STABLEDGE_TUI_BRIDGE";
/// 拉起宿主后最多等多久（sidecar 冷启动要十几秒，桥比 sidecar 先起，一般几秒内就能连）。
pub(crate) const HOST_START_TIMEOUT: Duration = Duration::from_secs(90);
pub(crate) const HOST_POLL_INTERVAL: Duration = Duration::from_millis(500);
pub(crate) const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
/// 等 `hello` 应答最多多久：旧端口被别的程序占了时它不会回话，不能一直卡着。
pub(crate) const HELLO_TIMEOUT: Duration = Duration::from_secs(10);
/// 错误对象里的语言键与参数（宿主 `tui_bridge/protocol.rs` 同名常量）。
pub(crate) const MESSAGE_KEY_FIELD: &str = "message_key";
const PARAMS_FIELD: &str = "params";
#[derive(Deserialize)]
pub(crate) struct BridgeFile {
    pub(crate) version: u32,
    pub(crate) port: u16,
    pub(crate) token: String,
    /// 写桥文件的宿主进程（老宿主可能不带）。
    #[serde(default)]
    pub(crate) pid: Option<u32>,
}

/// 桥文件位置：`STABLEDGE_TUI_BRIDGE` > e2e 数据目录 > 系统配置目录。
pub fn bridge_file_path() -> PathBuf {
    bridge_file_path_named(DATA_DIR_NAME)
}

/// 同 [`bridge_file_path`]，数据根目录名由调用方给：无界面的 acp / exec（[`crate::headless`]）用
/// `stabledge_storage_locator::DATA_DIR_NAME`，和同包宿主同源（内部版改了这个名字）。
pub(crate) fn bridge_file_path_named(data_dir_name: &str) -> PathBuf {
    if let Some(path) = std::env::var_os(BRIDGE_FILE_ENV) {
        return PathBuf::from(path);
    }
    let root = match std::env::var_os(E2E_DATA_DIR_ENV) {
        Some(base) => PathBuf::from(base).join(data_dir_name),
        None => config_root().join(data_dir_name),
    };
    root.join(BRIDGE_FILE)
}

fn config_root() -> PathBuf {
    let var = if cfg!(windows) {
        "APPDATA"
    } else {
        "XDG_CONFIG_HOME"
    };
    if let Some(dir) = std::env::var_os(var) {
        return PathBuf::from(dir);
    }
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_default();
    if cfg!(target_os = "macos") {
        home.join("Library").join("Application Support")
    } else {
        home.join(".config")
    }
}

pub struct Bridge {
    stream: TcpStream,
    next_id: u64,
}

pub(crate) fn read_bridge_file(path: &Path) -> Option<BridgeFile> {
    let raw = std::fs::read(path).ok()?;
    serde_json::from_slice::<BridgeFile>(&raw)
        .ok()
        .filter(|f| f.version == BRIDGE_FILE_VERSION)
}

/// 连上并通过 `hello`。成功返回连接和 `hello` 的结果；宿主拒了协议版本时是
/// [`Failure::Incompatible`]，调用方不要再重试。
pub(crate) fn try_connect(path: &Path) -> Result<(TcpStream, Value), Failure> {
    let file = read_bridge_file(path).ok_or_else(|| t("tui:cli.noBridgeFile"))?;
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, file.port));
    let stream = TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT).map_err(|e| e.to_string())?;
    let mut writer = stream.try_clone().map_err(|e| e.to_string())?;
    let mut hello = hello_request(0, &file.token);
    let sent = frame::encode_line(&hello).and_then(|line| writer.write_all(&line));
    secret_methods::scrub(&mut hello);
    sent.map_err(|e| e.to_string())?;
    let mut line = String::new();
    stream
        .set_read_timeout(Some(HELLO_TIMEOUT))
        .map_err(|e| e.to_string())?;
    BufReader::new(stream.try_clone().map_err(|e| e.to_string())?)
        .read_line(&mut line)
        .map_err(|e| e.to_string())?;
    // 握手完了读线程要一直等推送：取消超时。
    stream.set_read_timeout(None).map_err(|e| e.to_string())?;
    let reply: Value = serde_json::from_str(&line).map_err(|e| e.to_string())?;
    if let Some(hint) = incompatible(&reply) {
        return Err(Failure::Incompatible(hint));
    }
    match parse_reply(&reply) {
        Some((_, Ok(result))) => {
            apply_ui_locale(&result);
            if let Some(hint) = crate::handshake::flavor_mismatch(&result) {
                return Err(Failure::Incompatible(hint));
            }
            if let Some(hint) = crate::handshake::unsupported_me_host(&result) {
                me_host::remember(file.pid);
                return Err(Failure::Incompatible(hint));
            }
            crate::flavor::remember(&result);
            Ok((stream, result))
        }
        Some((_, Err(error))) => Err(error.to_string().into()),
        None => Err(t("tui:cli.badReply").into()),
    }
}

/// 连不上已有宿主时怎么办。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fallback {
    /// 报错退出（`--no-spawn`）。
    Fail,
    /// 拉起独立宿主（同目录的 `stabledge-host` / 图形版，或 `STABLEDGE_TUI_HOST`）。
    Spawn,
    /// 旧版图形版占着单实例、没开终端桥：不起宿主，短等一下桥，等不到给说明页（`host_probe`）。
    Occupied,
}

/// 连一次现在的桥（读桥文件、握手），不重试、不起宿主。
pub(crate) fn try_bridge() -> Result<(Bridge, Value), Failure> {
    try_connect(&bridge_file_path()).map(|(stream, hello)| (Bridge { stream, next_id: 1 }, hello))
}

/// 有没有可以拉起的独立宿主程序。
pub fn external_host_available() -> bool {
    spawn::host_exe().is_some()
}

/// 另开一条短连接看宿主现在的登录状态（`hello` 应答里的 `auth`），不占主连接。
pub fn probe_auth() -> Option<Value> {
    try_connect(&bridge_file_path())
        .ok()
        .map(|(_, hello)| hello["auth"].clone())
}

/// 起宿主前要不要删桥文件：只有它还是刚才连不上的那一份才删。多个窗口同时起宿主时，
/// 别的窗口拉起的宿主可能刚写了新的，删了大家都连不上。
pub(crate) fn stale_file_unchanged(snapshot: Option<&[u8]>, current: Option<&[u8]>) -> bool {
    matches!((snapshot, current), (Some(before), Some(now)) if before == now)
}

pub(crate) fn remove_if_unchanged(path: &Path, snapshot: Option<&[u8]>) {
    let current = std::fs::read(path).ok();
    if stale_file_unchanged(snapshot, current.as_deref()) {
        let _ = std::fs::remove_file(path);
    }
}

/// 断线重连用：桥还是连不上时拉起独立宿主（不等它起来，调用方自己轮询，顺带用
/// [`poll_spawned`] 看它退没退）。宿主已经被别的窗口拉起时，多出来的这个会自己退出。
pub fn respawn_host() -> Result<Child, String> {
    let path = bridge_file_path();
    let snapshot = std::fs::read(&path).ok();
    spawn::spawn_host(&path, snapshot.as_deref(), &|_| {})
}

/// 连宿主；连不上时按 `fallback` 处理。`progress` 用来打印「正在启动…」。
pub fn connect(fallback: Fallback, progress: impl Fn(&str)) -> Result<(Bridge, Value), String> {
    let path = bridge_file_path();
    let snapshot = std::fs::read(&path).ok();
    match try_connect(&path) {
        Ok((stream, hello)) => return Ok((Bridge { stream, next_id: 1 }, hello)),
        Err(Failure::Incompatible(hint)) => return Err(hint),
        Err(Failure::Retry(_)) => {}
    }
    match fallback {
        Fallback::Fail => Err(t("tui:cli.unreachable")),
        // 启动线程对 Occupied 走 host_probe::wait_for_occupied，不到这里；到了也不起宿主。
        Fallback::Occupied => Err(crate::host_probe::old_gui_summary()),
        Fallback::Spawn => {
            let child = spawn::spawn_host(&path, snapshot.as_deref(), &progress)?;
            wait_for_host(&path, Some(child), &progress)
        }
    }
}

/// 等宿主的桥起来。`child` 是自己拉起的宿主：它一起来就退了时看退出码，不白等到超时。
fn wait_for_host(
    path: &Path,
    mut child: Option<Child>,
    progress: &impl Fn(&str),
) -> Result<(Bridge, Value), String> {
    let mut deadline = Instant::now() + HOST_START_TIMEOUT;
    let mut backoff = Backoff::default();
    while Instant::now() < deadline {
        std::thread::sleep(HOST_POLL_INTERVAL);
        // 中间的连接错误（含桥文件路径、端口）不给用户看；版本被拒时不必等到超时。
        // 刚拉起的是不够用的旧 Me 图形版：换成包里自带的宿主接着等（`me_host`）。
        match try_connect(path) {
            Ok((stream, hello)) => return Ok((Bridge { stream, next_id: 1 }, hello)),
            Err(Failure::Incompatible(hint)) => {
                if !me_host::replace(path, &mut child, progress)? {
                    return Err(hint);
                }
                deadline = Instant::now() + HOST_START_TIMEOUT;
                continue;
            }
            Err(Failure::Retry(_)) => {}
        }
        match poll_spawned(&mut child) {
            EarlyExit::KeepWaiting => {}
            // 另一个宿主拿着锁：先短等它的桥，还不通就按退避重新拉起（它可能正在退）。
            EarlyExit::Locked => {
                match spawn_backoff::after_locked(path, &mut backoff, &mut child, progress)? {
                    Some(connected) => return Ok(connected),
                    None => deadline = Instant::now() + HOST_START_TIMEOUT,
                }
            }
            EarlyExit::Stop(message) => return Err(message),
        }
    }
    Err(t("tui:cli.hostTimeout"))
}

/// `{"id", "result"}` 或 `{"id", "error"}` → (id, 结果)；推送帧返回 `None`。
pub fn parse_reply(value: &Value) -> Option<(u64, Result<Value, RemoteError>)> {
    let id = value.get("id")?.as_u64()?;
    let Some(error) = value.get("error").cloned() else {
        let result = value.get("result").cloned().unwrap_or(Value::Null);
        return Some((id, Ok(result)));
    };
    let field = |key: &str| {
        error
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned()
    };
    Some((
        id,
        Err(RemoteError {
            code: field("code"),
            message: field("message"),
            message_key: Some(field(MESSAGE_KEY_FIELD)).filter(|key| !key.is_empty()),
            params: string_pairs(error.get(PARAMS_FIELD)),
            retry_after_seconds: error.get("retry_after_seconds").and_then(Value::as_u64),
            extra: Box::new(error.clone()),
        }),
    ))
}

/// 一行宿主输出 → 主循环消息。
pub fn parse_line(line: &str) -> Option<Msg> {
    let value: Value = serde_json::from_str(line).ok()?;
    if let Some(name) = value.get("event").and_then(Value::as_str) {
        let data = value.get("data").cloned().unwrap_or(Value::Null);
        return Some(Msg::Event {
            name: name.to_owned(),
            data,
        });
    }
    parse_reply(&value).map(|(id, result)| Msg::Reply { id, result })
}

impl Bridge {
    /// 重连后接着旧连接的请求号往下编，可能还在路上的旧应答不会对上新请求。
    pub fn carry_ids(&mut self, old: &Bridge) {
        self.next_id = self.next_id.max(old.next_id);
    }

    /// 起读线程；宿主断开时送一条 [`Msg::BridgeClosed`]（主循环据此自动重连）。
    pub fn spawn_reader(&self, tx: Sender<Msg>) -> Result<(), String> {
        let stream = self.stream.try_clone().map_err(|e| e.to_string())?;
        std::thread::spawn(move || {
            for line in BufReader::new(stream).lines() {
                let Ok(line) = line else { break };
                if let Some(msg) = parse_line(&line) {
                    if tx.send(msg).is_err() {
                        return;
                    }
                }
            }
            let _ = tx.send(Msg::BridgeClosed);
        });
        Ok(())
    }

    /// 发一个请求，返回请求 id（应答经读线程回到主循环）。
    pub fn request(&mut self, method: &str, params: Value) -> Result<u64, String> {
        let id = self.next_id;
        self.next_id += 1;
        let mut line = json!({"id": id, "method": method, "params": params});
        // 整行一次写完；缓冲释放时清零，敏感方法的 `params` 写完就清零（调用方移交进来的那份）。
        let sent = frame::encode_line(&line).and_then(|bytes| self.stream.write_all(&bytes));
        if secret_methods::is_sensitive(method) {
            secret_methods::scrub(&mut line);
        }
        sent.map_err(|e| t!("tui:cli.sendFailed", error = e))?;
        Ok(id)
    }
}

#[cfg(test)]
#[path = "bridge_tests.rs"]
mod tests;
