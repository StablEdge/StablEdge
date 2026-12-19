//! xdg-desktop-portal ScreenCast 的 D-Bus 调用，用 zbus 的阻塞 API 手写（不引 ashpd）。
//!
//! 每路流各开一条会话总线连接：portal 会话跟着连接走，连接一断会话就没了，分开放才能各关各的。
//! 带交互的调用（CreateSession / SelectSources / Start）都要先订阅自己那条 Request 的 `Response`
//! 再发调用，否则回得快时会漏掉。

use std::collections::HashMap;
use std::os::fd::OwnedFd;
use std::pin::Pin;
use std::time::Duration;

use futures_util::StreamExt;
use zbus::blocking::{Connection, Proxy};
use zbus::proxy::SignalStream;
use zbus::zvariant::{DynamicType, OwnedObjectPath, Value};

use super::results::{self, Results, StartedStream, SOURCE_MONITOR, SOURCE_WINDOW};
use super::session::{Session, DESTINATION};
use super::wait::{block_on, Interrupted, Pending};
use super::{bus, pw_version, PortalError, PortalProbe, PortalRequest};
use crate::focus::capture::linux::Unavailable;

const DESKTOP_PATH: &str = "/org/freedesktop/portal/desktop";
const REQUEST_PATH_PREFIX: &str = "/org/freedesktop/portal/desktop/request";
const SCREENCAST_IFACE: &str = "org.freedesktop.portal.ScreenCast";
const REQUEST_IFACE: &str = "org.freedesktop.portal.Request";

/// probe 每次总线调用最多等多久：portal 刚被拉起时要一两秒，再久就当它起不来。
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
/// request 里每次方法调用最多等多久。这些调用只是登记请求、马上返回；
/// 等用户在系统框里操作靠的是 `Response` 信号，不受它限制。
const CALL_TIMEOUT: Duration = Duration::from_secs(30);
/// 等一个 `Response` 的总上限：portal 进程在用户操作期间崩了时 `Response` 永远不来，
/// 带 token 自动恢复那条路又没有取消入口；10 分钟远长于正常在系统框里的操作。
const RESPONSE_LIMIT: Duration = Duration::from_secs(600);

/// `cursor_mode` 从接口版本 2 起有，`persist_mode` / `restore_token` 从 4 起有。
const CURSOR_MODE_SINCE: u32 = 2;
const PERSIST_SINCE: u32 = 4;
/// CursorMode 位 1：画面里不画鼠标，免得鼠标一动就被当成画面变化。
const CURSOR_HIDDEN: u32 = 1;
/// persist_mode 2：一直记住用户的选择，直到用户在系统里撤销。
const PERSIST_UNTIL_REVOKED: u32 = 2;
/// Request.Response 的 response：0 成功、1 用户取消；其余是被拒或以别的方式结束。
const RESPONSE_OK: u32 = 0;
const RESPONSE_CANCELLED: u32 = 1;
/// handle_token 只能含字母、数字、下划线。
const TOKEN_PREFIX: &str = "stabledge_";

/// 用户选好、已经开始的一路流，加上读帧要的 PipeWire fd。
pub(super) struct Started {
    pub session: Session,
    pub stream: StartedStream,
    pub restore_token: Option<String>,
    pub remote: OwnedFd,
}

fn bus_error(e: impl std::fmt::Display) -> PortalError {
    PortalError::Bus(e.to_string())
}

fn portal_proxy<'p>(
    conn: &Connection,
    path: &'p str,
    iface: &'static str,
) -> zbus::Result<Proxy<'p>> {
    bus::proxy(conn, DESTINATION, path, iface)
}

/// 读 ScreenCast 的版本与能力，不弹框、不连 PipeWire。没有会话总线、没有 portal 服务、
/// 没有 PipeWire 三种情况都立刻返回（portal 装了但起不来时最多等 `PROBE_TIMEOUT`）。
pub(super) fn probe() -> Result<PortalProbe, Unavailable> {
    let conn = bus::connect(PROBE_TIMEOUT)
        .map_err(|e| Unavailable::Other(format!("no session bus: {e}")))?;
    match bus::name_reachable(&conn, DESTINATION) {
        Ok(true) => {}
        Ok(false) => return Err(Unavailable::NoPortal),
        Err(e) => return Err(Unavailable::Other(format!("session bus: {e}"))),
    }
    let probe = probe_on(&conn)?;
    if bus::pipewire_socket().is_none() {
        return Err(Unavailable::Other("no pipewire socket".to_owned()));
    }
    // 只读库里的版本串，不初始化、不连接。
    if let Some(why) = pw_version::too_old(&pw_version::library_version()) {
        return Err(Unavailable::Other(why));
    }
    Ok(probe)
}

/// 两类来源都给不出时照样返回 Ok，由调用方判成 NoSourceTypes。
fn probe_on(conn: &Connection) -> Result<PortalProbe, Unavailable> {
    let portal = portal_proxy(conn, DESKTOP_PATH, SCREENCAST_IFACE)
        .map_err(|e| Unavailable::Other(e.to_string()))?;
    // portal 不实现 ScreenCast、或者起不来超时，都按没有 portal 算。
    let version: u32 = portal.get_property("version").map_err(|e| {
        tracing::info!(error = %e, "focus portal: ScreenCast not reachable");
        Unavailable::NoPortal
    })?;
    let sources: u32 = portal
        .get_property("AvailableSourceTypes")
        .map_err(|e| Unavailable::Other(e.to_string()))?;
    let cursors: u32 = if version >= CURSOR_MODE_SINCE {
        portal
            .get_property("AvailableCursorModes")
            .unwrap_or_default()
    } else {
        0
    };
    Ok(PortalProbe {
        version,
        monitor: sources & SOURCE_MONITOR != 0,
        window: sources & SOURCE_WINDOW != 0,
        persist: version >= PERSIST_SINCE,
        cursor_hidden: cursors & CURSOR_HIDDEN != 0,
    })
}

/// 请求的来源类型与系统给得出的取交集；一样都没有时直接报不可用，不弹框。
pub(super) fn requested_types(
    req: &PortalRequest,
    probe: &PortalProbe,
) -> Result<u32, PortalError> {
    let mut types = 0;
    if req.monitor && probe.monitor {
        types |= SOURCE_MONITOR;
    }
    if req.window && probe.window {
        types |= SOURCE_WINDOW;
    }
    if types == 0 {
        return Err(PortalError::Unavailable(format!(
            "requested monitor={} window={} but portal offers monitor={} window={}",
            req.monitor, req.window, probe.monitor, probe.window
        )));
    }
    Ok(types)
}

/// Request 对象的路径：发送方唯一名去掉开头的 `:`、`.` 换成 `_`，再接上 handle_token。
pub(super) fn request_path(sender: &str, token: &str) -> String {
    let sender = sender.trim_start_matches(':').replace('.', "_");
    format!("{REQUEST_PATH_PREFIX}/{sender}/{token}")
}

pub(super) fn response_outcome(code: u32, results: Results) -> Result<Results, PortalError> {
    match code {
        RESPONSE_OK => Ok(results),
        RESPONSE_CANCELLED => Err(PortalError::Cancelled),
        _ => Err(PortalError::Denied),
    }
}

fn new_token() -> String {
    format!("{TOKEN_PREFIX}{}", uuid::Uuid::new_v4().simple())
}

/// 建会话、选来源、开始、拿 PipeWire fd；可能弹系统框，阻塞到用户选完或 `pending` 被取消。
pub(super) fn start(req: &PortalRequest, pending: &Pending) -> Result<Started, PortalError> {
    let conn = bus::connect(CALL_TIMEOUT).map_err(bus_error)?;
    let probe = probe_on(&conn).map_err(|e| PortalError::Unavailable(format!("{e:?}")))?;
    let types = requested_types(req, &probe)?;
    let portal = portal_proxy(&conn, DESKTOP_PATH, SCREENCAST_IFACE).map_err(bus_error)?;
    let sender = conn
        .unique_name()
        .map(|name| name.to_string())
        .ok_or_else(|| PortalError::Bus("connection has no unique name".to_owned()))?;
    let caller = Caller {
        conn: &conn,
        portal: &portal,
        sender: &sender,
        pending,
    };

    let token = new_token();
    let session_token = new_token();
    let options = HashMap::from([
        ("handle_token", Value::from(token.as_str())),
        ("session_handle_token", Value::from(session_token.as_str())),
    ]);
    let created = caller.request(&token, "CreateSession", &(options,))?;
    let path = results::string_field(&created, "session_handle")
        .ok_or_else(|| PortalError::Bus("CreateSession returned no session_handle".to_owned()))?;
    let path = OwnedObjectPath::try_from(path).map_err(bus_error)?;
    let session = Session::open(&conn, path).map_err(bus_error)?;

    let token = new_token();
    let mut options = HashMap::from([
        ("handle_token", Value::from(token.as_str())),
        ("types", Value::from(types)),
        ("multiple", Value::from(false)),
    ]);
    if probe.cursor_hidden {
        options.insert("cursor_mode", Value::from(CURSOR_HIDDEN));
    }
    if probe.persist {
        options.insert("persist_mode", Value::from(PERSIST_UNTIL_REVOKED));
        if let Some(restore) = req.restore_token.as_deref().filter(|t| !t.is_empty()) {
            options.insert("restore_token", Value::from(restore));
        }
    }
    caller.request(&token, "SelectSources", &(session.path(), options))?;

    let token = new_token();
    let options = HashMap::from([("handle_token", Value::from(token.as_str()))]);
    let started = caller.request(&token, "Start", &(session.path(), "", options))?;
    let stream = results::first_stream(&started)
        .ok_or_else(|| PortalError::Bus("Start returned no stream".to_owned()))?;
    let restore_token = results::string_field(&started, "restore_token");

    let no_options: HashMap<&str, Value<'_>> = HashMap::new();
    let remote: zbus::zvariant::OwnedFd = portal
        .call("OpenPipeWireRemote", &(session.path(), no_options))
        .map_err(bus_error)?;
    Ok(Started {
        session,
        stream,
        restore_token,
        remote: OwnedFd::from(remote),
    })
}

struct Caller<'c, 'p> {
    conn: &'c Connection,
    portal: &'c Proxy<'p>,
    sender: &'c str,
    pending: &'c Pending,
}

impl Caller<'_, '_> {
    /// 发一个带 Request 的调用并等它的 `Response`（用户在系统框里操作期间一直阻塞）。
    /// 被 `cancel_pending` 打断时关掉这个 Request（系统框随之消失），返回 `Cancelled`。
    fn request<B>(&self, token: &str, method: &str, body: &B) -> Result<Results, PortalError>
    where
        B: serde::Serialize + DynamicType,
    {
        if self.pending.is_cancelled() {
            return Err(PortalError::Cancelled);
        }
        let expected = request_path(self.sender, token);
        let mut responses = self.responses(&expected)?;
        let handle: OwnedObjectPath = self.portal.call(method, body).map_err(bus_error)?;
        if handle.as_str() != expected {
            // 很老的 portal 不认 handle_token，只能改订它给的路径；这中间回来的 Response 会漏掉。
            tracing::warn!(
                method,
                handle = handle.as_str(),
                "focus portal: request handle differs from handle_token"
            );
            responses = self.responses(handle.as_str())?;
        }
        let message = match self.pending.wait(responses.next(), RESPONSE_LIMIT) {
            Ok(message) => message,
            Err(why) => {
                self.close_request(handle.as_str());
                return Err(match why {
                    Interrupted::Cancelled => PortalError::Cancelled,
                    Interrupted::TimedOut => {
                        PortalError::Bus(format!("{method}: no response within {RESPONSE_LIMIT:?}"))
                    }
                });
            }
        };
        let message =
            message.ok_or_else(|| PortalError::Bus(format!("{method}: response stream ended")))?;
        let (code, results): (u32, Results) = message.body().deserialize().map_err(bus_error)?;
        response_outcome(code, results)
    }

    fn responses(&self, path: &str) -> Result<Pin<Box<SignalStream<'static>>>, PortalError> {
        let request = portal_proxy(self.conn, path, REQUEST_IFACE).map_err(bus_error)?;
        let stream = block_on(request.inner().receive_signal("Response")).map_err(bus_error)?;
        Ok(Box::pin(stream))
    }

    /// portal 关掉 Request 后不再发 `Response`；不等回复，关不掉也只记日志。
    fn close_request(&self, path: &str) {
        let closed = portal_proxy(self.conn, path, REQUEST_IFACE)
            .and_then(|request| request.call_noreply("Close", &()));
        if let Err(e) = closed {
            tracing::debug!(error = %e, "focus portal: Request.Close failed");
        }
    }
}
