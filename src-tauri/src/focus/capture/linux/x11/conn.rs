//! 到 X 服务器的连接：进程内共用一条，断了下次调用时重连。
//!
//! 连上发现是 XWayland 就当场放掉连接、记下结论，之后不再连：同一进程的 `$DISPLAY` 不会从
//! XWayland 变成真 X，而一直占着连接会让按需启动的 XWayland 退不了。
//!
//! 用 xcb 而不用 Xlib：Xlib 的错误处理器是整个进程共用的，GTK 已经装了自己的，窗口在两次请求之间
//! 关掉产生的 BadWindow 会走到默认处理器把进程退掉；xcb 的错误跟着各自的请求回来。
//! xcb 的 `Connection` 是线程安全的，几个阻塞线程可以同时发请求。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use xcb::{composite, randr, shm, x, Xid};

/// 连接时一次取好的原子。只取已存在的（`only_if_exists`），不往服务器里塞新名字；不存在就是 NONE。
pub(super) struct Atoms {
    pub client_list_stacking: x::Atom,
    pub client_list: x::Atom,
    pub wm_name: x::Atom,
    pub wm_pid: x::Atom,
    pub wm_state: x::Atom,
    pub wm_state_hidden: x::Atom,
    pub wm_state_skip_taskbar: x::Atom,
    pub wm_window_type: x::Atom,
    pub wm_type_dock: x::Atom,
    pub wm_type_desktop: x::Atom,
    pub wm_desktop: x::Atom,
    pub current_desktop: x::Atom,
    /// ICCCM 的 `WM_STATE`（窗口管理器给客户窗口打的，第一个值 3 是 Iconic）。
    pub icccm_state: x::Atom,
    /// `_NET_WM_CM_S<屏号>`：这个选择有主人，说明有合成器在跑。
    pub cm_selection: x::Atom,
}

const ATOM_NAMES: [&str; 13] = [
    "_NET_CLIENT_LIST_STACKING",
    "_NET_CLIENT_LIST",
    "_NET_WM_NAME",
    "_NET_WM_PID",
    "_NET_WM_STATE",
    "_NET_WM_STATE_HIDDEN",
    "_NET_WM_STATE_SKIP_TASKBAR",
    "_NET_WM_WINDOW_TYPE",
    "_NET_WM_WINDOW_TYPE_DOCK",
    "_NET_WM_WINDOW_TYPE_DESKTOP",
    "_NET_WM_DESKTOP",
    "_NET_CURRENT_DESKTOP",
    "WM_STATE",
];

fn intern_atoms(conn: &xcb::Connection, screen_num: usize) -> Atoms {
    let cm_name = format!("_NET_WM_CM_S{screen_num}");
    let names: Vec<&str> = ATOM_NAMES.iter().copied().chain([cm_name.as_str()]).collect();
    let cookies: Vec<_> = names
        .iter()
        .map(|name| {
            conn.send_request(&x::InternAtom {
                only_if_exists: true,
                name: name.as_bytes(),
            })
        })
        .collect();
    // 按发请求的顺序逐个取，不用下标；取不到（连接断了）就是 NONE。
    let mut got = cookies
        .into_iter()
        .map(|cookie| conn.wait_for_reply(cookie).map_or(x::ATOM_NONE, |r| r.atom()));
    let mut next = || got.next().unwrap_or(x::ATOM_NONE);
    Atoms {
        client_list_stacking: next(),
        client_list: next(),
        wm_name: next(),
        wm_pid: next(),
        wm_state: next(),
        wm_state_hidden: next(),
        wm_state_skip_taskbar: next(),
        wm_window_type: next(),
        wm_type_dock: next(),
        wm_type_desktop: next(),
        wm_desktop: next(),
        current_desktop: next(),
        icccm_state: next(),
        cm_selection: next(),
    }
}

/// 服务器那边有什么：连接时查一次，随连接缓存。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(super) struct ServerInfo {
    /// 服务器是 XWayland：按约定只看有没有 `XWAYLAND` 扩展。
    pub xwayland: bool,
    /// 辅助信号，只进日志、不参与判断：RandR 输出名以 `XWAYLAND` 开头（老版本 XWayland 没有扩展时
    /// 也是这样命名）。
    pub xwayland_output_names: bool,
    /// 辅助信号，只进日志、不参与判断：环境里有非空的 `WAYLAND_DISPLAY`。
    pub wayland_display_env: bool,
    /// RandR 版本（主, 次）；没有这个扩展为 `None`。
    pub randr: Option<(u32, u32)>,
    /// Composite ≥ 0.2（有 `NameWindowPixmap`）。
    pub composite: bool,
    /// MIT-SHM 可用。
    pub shm: bool,
}

pub(super) struct Session {
    pub conn: xcb::Connection,
    pub screen_num: usize,
    pub root: x::Window,
    pub root_visual: x::Visualid,
    pub root_depth: u8,
    pub atoms: Atoms,
    pub info: ServerInfo,
}

static SESSION: Mutex<Option<Arc<Session>>> = Mutex::new(None);
/// 探到过 X 服务器是 XWayland（只看 `XWAYLAND` 扩展）。置上后本进程不再连。
static XWAYLAND_SEEN: AtomicBool = AtomicBool::new(false);

const XWAYLAND_REASON: &str = "the X server is XWayland";

/// 这个进程本就不该走 X11：没有 `$DISPLAY`，或者探到过 XWayland。为假时连不上算一时出错。
pub(super) fn not_x11_session() -> bool {
    XWAYLAND_SEEN.load(Ordering::Relaxed) || !display_set()
}

fn display_set() -> bool {
    std::env::var_os("DISPLAY").is_some_and(|display| !display.is_empty())
}

/// 当前连接；没有或者已经断了就重连。连不上（没有 `$DISPLAY`、服务器不在）或者是 XWayland
/// 返回原因。
pub(super) fn session() -> Result<Arc<Session>, String> {
    if XWAYLAND_SEEN.load(Ordering::Relaxed) {
        return Err(XWAYLAND_REASON.to_owned());
    }
    let mut slot = SESSION.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(existing) = slot.as_ref() {
        if existing.conn.has_error().is_ok() {
            return Ok(Arc::clone(existing));
        }
        tracing::info!("focus x11 connection lost, reconnecting");
        *slot = None;
    }
    let fresh = connect()?;
    if fresh.info.xwayland {
        XWAYLAND_SEEN.store(true, Ordering::Relaxed);
        tracing::info!(info = ?fresh.info, "focus x11 backend skipped: the X server is XWayland");
        // fresh 在这里析构，连接随之关掉。
        return Err(XWAYLAND_REASON.to_owned());
    }
    let fresh = Arc::new(fresh);
    *slot = Some(Arc::clone(&fresh));
    Ok(fresh)
}

fn connect() -> Result<Session, String> {
    if !display_set() {
        return Err("DISPLAY is not set".to_owned());
    }
    let (conn, screen_num) = xcb::Connection::connect_with_extensions(
        None,
        &[],
        &[xcb::Extension::RandR, xcb::Extension::Composite, xcb::Extension::Shm],
    )
    .map_err(|e| format!("connect to X server failed: {e}"))?;
    let screen_num = usize::try_from(screen_num).unwrap_or(0);
    let (root, root_visual, root_depth) = {
        let setup = conn.get_setup();
        let screen = setup
            .roots()
            .nth(screen_num)
            .ok_or_else(|| format!("X server has no screen {screen_num}"))?;
        (screen.root(), screen.root_visual(), screen.root_depth())
    };
    let atoms = intern_atoms(&conn, screen_num);
    let mut info = query_extensions(&conn);
    if info.randr.is_some() {
        info.xwayland_output_names = outputs_named_xwayland(&conn, root);
    }
    info.wayland_display_env = std::env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty());
    tracing::info!(?info, screen_num, "focus x11 connected");
    Ok(Session {
        conn,
        screen_num,
        root,
        root_visual,
        root_depth,
        atoms,
        info,
    })
}

fn query_extensions(conn: &xcb::Connection) -> ServerInfo {
    let active: Vec<xcb::Extension> = conn.active_extensions().collect();
    let has = |ext: xcb::Extension| active.contains(&ext);
    // 扩展要先报一次客户端支持的版本，服务器才按这个版本回话（RandR 1.5 起才有 GetMonitors）。
    let randr = has(xcb::Extension::RandR)
        .then(|| {
            let cookie = conn.send_request(&randr::QueryVersion {
                major_version: 1,
                minor_version: 5,
            });
            conn.wait_for_reply(cookie).ok()
        })
        .flatten()
        .map(|r| (r.major_version(), r.minor_version()));
    let composite = has(xcb::Extension::Composite)
        && conn
            .wait_for_reply(conn.send_request(&composite::QueryVersion {
                client_major_version: 0,
                client_minor_version: 4,
            }))
            .is_ok_and(|r| (r.major_version(), r.minor_version()) >= (0, 2));
    let shm = has(xcb::Extension::Shm)
        && conn
            .wait_for_reply(conn.send_request(&shm::QueryVersion {}))
            .is_ok();
    let xwayland = conn
        .wait_for_reply(conn.send_request(&x::QueryExtension {
            name: b"XWAYLAND",
        }))
        .is_ok_and(|r| r.present());
    ServerInfo {
        xwayland,
        randr,
        composite,
        shm,
        ..ServerInfo::default()
    }
}

/// 老一些的 XWayland 没有 `XWAYLAND` 扩展，但它的 RandR 输出名都是 `XWAYLAND0`、`XWAYLAND1`……
fn outputs_named_xwayland(conn: &xcb::Connection, root: x::Window) -> bool {
    let Ok(resources) = conn.wait_for_reply(
        conn.send_request(&randr::GetScreenResourcesCurrent { window: root }),
    ) else {
        return false;
    };
    let cookies: Vec<_> = resources
        .outputs()
        .iter()
        .map(|output| {
            conn.send_request(&randr::GetOutputInfo {
                output: *output,
                config_timestamp: resources.config_timestamp(),
            })
        })
        .collect();
    let mut any = false;
    for cookie in cookies {
        if let Ok(info) = conn.wait_for_reply(cookie) {
            any |= info.name().starts_with(b"XWAYLAND");
        }
    }
    any
}

impl Session {
    /// 现在有没有合成器在跑（`_NET_WM_CM_S<屏号>` 有主人）。合成器可能中途开关，每次现查。
    pub(super) fn compositor_running(&self) -> bool {
        if self.atoms.cm_selection.is_none() {
            return false;
        }
        self.conn
            .wait_for_reply(self.conn.send_request(&x::GetSelectionOwner {
                selection: self.atoms.cm_selection,
            }))
            .is_ok_and(|r| !r.owner().is_none())
    }

    /// 截窗口能不能截到窗口自己的内容（被挡住也行）。
    pub(super) fn window_offscreen(&self) -> bool {
        self.info.composite && !self.info.xwayland && self.compositor_running()
    }
}

/// 这个错误是不是"窗口或可绘制对象已经不存在了"。
pub(super) fn is_gone(error: &xcb::Error) -> bool {
    matches!(
        error,
        xcb::Error::Protocol(xcb::ProtocolError::X(
            x::Error::Window(_) | x::Error::Drawable(_),
            _
        ))
    )
}

/// 错误写进日志用的文字（xcb 自己的 Display 只有一句 "xcb protocol error"）。
pub(super) fn describe(error: &xcb::Error) -> String {
    format!("{error:?}")
}
