//! Linux：二次启动时把最近的工作区窗口叫回来（取消最小化、显示、提到前面），以及把第二个进程
//! 带的激活凭证交给第一个实例。
//!
//! 为什么不照搬 Windows 那三步（`unminimize` → `show` → `set_focus`）：
//! - tao 在 Linux 上的 `set_focus` 只在它记的「最小化」标记为假、窗口可见时才调
//!   `gtk_window_present`；这个标记靠窗口状态事件更新，刚发出去的「取消最小化」还没生效，
//!   Wayland 上 GDK 也拿不到合成器那边的最小化状态，于是最小化的窗口这一步什么都不做；
//! - Wayland 上没有「取消最小化」的协议，合成器只在窗口被**激活**时把它恢复，而激活要带
//!   启动方给的凭证（xdg-activation）。凭证在第二个进程的环境变量里，单实例插件不转环境变量。
//!
//! 所以这里：第二个进程在单实例插件拦下它之前把凭证写进用户运行目录（[`stash_activation_token`]），
//! 第一个实例在回调里取走（[`take_activation_token`]），在 GTK 主线程上把凭证交给 GDK 再
//! `present`；拿不到焦点（没有凭证、凭证无效）时给窗口挂上「请求关注」，窗口被激活时摘掉。
//! GNOME 在 Wayland 上对没有有效凭证的激活请求会弹「已就绪」提示，等同于请求关注。
//!
//! 没有凭证的叫回（从 ssh 或终端再起一次、托盘菜单）补录 #4：
//! - X11：不带时间戳 present 会被防抢焦点拦下，最小化的窗口就一直最小化；凭证里没有时间时
//!   改用 X 服务器当前时间（和托盘叫回一样）；
//! - Wayland：客户端没法自己取消最小化。present 后窗口没被激活就把它撤掉再显示一次（和从
//!   托盘叫回隐藏的窗口同一条路），合成器当新窗口摆放，不再是最小化；代价是窗口位置由
//!   合成器重新定。仍拿不到焦点时照旧请求关注。
//!
//! present 之后没被激活时怎么补救（含 X11 上最小化叫回的焦点竞争）见 `single_instance_linux_retry.rs`。

use std::ffi::{c_char, CString};
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use gtk::prelude::*;
use tauri::{Runtime, Window};

use crate::launch_args::activation_token;
use crate::single_instance::LOG_TARGET;

#[path = "single_instance_linux_retry.rs"]
mod retry;
use retry::{request_attention_unless_active, Retry};

/// 用户运行目录（每个用户一份、只有本人能进）。没有它就不交接凭证。
const RUNTIME_DIR_ENV: &str = "XDG_RUNTIME_DIR";
/// 凭证文件只给本人读写。
const TOKEN_FILE_MODE: u32 = 0o600;
/// 写凭证先写到这个后缀的临时文件再改名，读的一方不会读到半截。
const WRITING_SUFFIX: &str = ".writing.";
/// 取凭证先把文件改名成这个后缀再读，同时到的另一个第二进程写的新文件不会被误删。
const CLAIMED_SUFFIX: &str = ".claimed.";
/// GDK 的 Wayland 显示对象的类型名；只有它上面才能调 Wayland 专有的接口。
const WAYLAND_DISPLAY_TYPE: &str = "GdkWaylandDisplay";
/// GDK 的 X11 显示对象的类型名；只有它上面的窗口才能取 X 服务器时间。
const X11_DISPLAY_TYPE: &str = "GdkX11Display";
/// `GDK_CURRENT_TIME`：不带时间戳。Wayland 上 GDK 见到它才会用交过去的激活凭证。
const CURRENT_TIME: u32 = gtk::gdk::ffi::GDK_CURRENT_TIME as u32;
/// present 之后隔这么久看窗口有没有被激活，没有就请求关注。
const ATTENTION_CHECK_DELAY: Duration = Duration::from_millis(500);

extern "C" {
    // GDK 3 Wayland 后端的公开接口（gdkwayland-sys 0.18 里有同名声明，tao 已链接 libgdk-3）：
    // 设下一次 present / 启动完成通知要用的激活凭证；GDK 复制字符串，不持有传入的指针。
    fn gdk_wayland_display_set_startup_notification_id(
        display: *mut gtk::gdk::ffi::GdkDisplay,
        startup_id: *const c_char,
    );
    // GDK 3 X11 后端的公开接口（同在 libgdk-3）：取 X 服务器当前时间，一次往返。
    fn gdk_x11_get_server_time(window: *mut gtk::gdk::ffi::GdkWindow) -> u32;
}

/// 第二个进程（以及冷启动的第一个实例，分不出来）：环境里带了激活凭证就写下来，交给第一个实例。
/// 必须早于单实例插件初始化（它在 Builder 构建时就把第二个进程结束掉）。失败只记日志。
pub(crate) fn stash_activation_token() {
    let Some(token) = activation_token::pick_token(|name| std::env::var(name).ok()) else {
        return;
    };
    let Some(path) = token_path() else {
        return;
    };
    let pid = std::process::id();
    let record = activation_token::encode(pid, now_ms(), &token);
    let writing = sibling(&path, WRITING_SUFFIX, pid);
    let written = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(TOKEN_FILE_MODE)
        .open(&writing)
        .and_then(|mut file| file.write_all(record.as_bytes()))
        .and_then(|()| std::fs::rename(&writing, &path));
    if let Err(error) = written {
        let _ = std::fs::remove_file(&writing);
        tracing::warn!(target: LOG_TARGET, %error, "stash activation token failed");
    }
}

/// 第一个实例：取走第二个进程留下的凭证（取一次删一次）。没有、过期或是自己写的都返回 `None`。
pub(crate) fn take_activation_token() -> Option<String> {
    let path = token_path()?;
    let pid = std::process::id();
    let claimed = sibling(&path, CLAIMED_SUFFIX, pid);
    std::fs::rename(&path, &claimed).ok()?;
    let text = std::fs::read_to_string(&claimed);
    let _ = std::fs::remove_file(&claimed);
    let token = activation_token::decode_fresh(&text.ok()?, pid, now_ms());
    tracing::info!(
        target: LOG_TARGET,
        found = token.is_some(),
        "activation token from second launch"
    );
    token
}

/// 二次启动叫回窗口。隐藏到托盘的窗口照旧经 `show` 回来；最小化的经 GTK 直接 present。
pub(crate) fn raise<R: Runtime>(window: &Window<R>, label: &str) {
    let token = take_activation_token();
    // tao 记的最小化标记在 Wayland 上不可信，取消最小化无条件发。
    if let Err(error) = window.unminimize() {
        tracing::warn!(target: LOG_TARGET, label, %error, "unminimize failed");
    }
    // 隐藏到托盘的窗口再显示会被 mutter 当新窗口摆放，小屏上先缩小免得被自动最大化（#11）。
    if let Err(error) = crate::commands::window_reshow::show(window) {
        tracing::warn!(target: LOG_TARGET, label, %error, "show failed");
    }
    let target = window.clone();
    let owned_label = label.to_owned();
    let scheduled =
        window.run_on_main_thread(move || present(&target, token.as_deref(), &owned_label));
    if let Err(error) = scheduled {
        tracing::warn!(target: LOG_TARGET, label, %error, "schedule present failed");
    }
}

/// GTK 主线程上：交凭证、取消最小化、present，随后看要不要请求关注。
fn present<R: Runtime>(window: &Window<R>, token: Option<&str>, label: &str) {
    let gtk_window = match window.gtk_window() {
        Ok(gtk_window) => gtk_window,
        Err(error) => {
            tracing::warn!(target: LOG_TARGET, label, %error, "reach gtk window failed");
            return;
        }
    };
    let display = gtk_window.display();
    let wayland = display.type_().name() == WAYLAND_DISPLAY_TYPE;
    let x11 = display.type_().name() == X11_DISPLAY_TYPE;
    let timestamp = match token {
        Some(token) if wayland => {
            set_wayland_startup_id(&display, Some(token));
            CURRENT_TIME
        }
        Some(token) => {
            // X11：启动标识里的时间戳让窗口管理器放行这次聚焦；没有就用 X 服务器时间。
            gtk_window.set_startup_id(token);
            activation_token::startup_timestamp(token)
                .or_else(|| x11_server_time(&gtk_window))
                .unwrap_or(CURRENT_TIME)
        }
        None => x11_server_time(&gtk_window).unwrap_or(CURRENT_TIME),
    };
    gtk_window.deiconify();
    gtk_window.present_with_time(timestamp);
    if wayland && token.is_some() {
        // 用过就清：凭证只能用一次，留着会让之后托盘叫回时的 present 拿旧凭证去激活而被拒。
        set_wayland_startup_id(&display, None);
    }
    tracing::info!(
        target: LOG_TARGET,
        label,
        wayland,
        with_token = token.is_some(),
        "window presented on second launch"
    );
    request_attention_unless_active(gtk_window, Retry::first(window, wayland, x11));
}

/// 托盘叫回（补录 #6）：窗口可能正被别的窗口压着。托盘菜单经 D-Bus 来，没有点击时间戳；
/// X11 上不带时间戳 present 会被防抢焦点拦下、只亮「需要注意」，所以用 X 服务器当前时间
/// ——比压在上面那个窗口最后一次被操作的时间新，窗口管理器就放行。Wayland 上没有凭证，
/// present 没激活就隐藏再显示一次（#4）；X11 上没激活就用新的服务器时间再 present 一次（Xorg #6）。
/// 必须在 GTK 主线程上调（托盘事件本就在）。
pub(crate) fn present_from_tray<R: Runtime>(window: &Window<R>) {
    let label = window.label();
    let gtk_window = match window.gtk_window() {
        Ok(gtk_window) => gtk_window,
        Err(error) => {
            tracing::warn!(target: LOG_TARGET, label, %error, "reach gtk window failed");
            return;
        }
    };
    let server_time = x11_server_time(&gtk_window);
    let x11 = server_time.is_some();
    let wayland = gtk_window.display().type_().name() == WAYLAND_DISPLAY_TYPE;
    gtk_window.deiconify();
    gtk_window.present_with_time(server_time.unwrap_or(CURRENT_TIME));
    tracing::info!(target: LOG_TARGET, label, x11, "window presented from tray");
    request_attention_unless_active(gtk_window, Retry::first(window, wayland, x11));
}

/// X11 上取 X 服务器当前时间（一次往返）；不是 X11 或窗口还没建好时为 `None`。
fn x11_server_time(gtk_window: &gtk::ApplicationWindow) -> Option<u32> {
    if gtk_window.display().type_().name() != X11_DISPLAY_TYPE {
        return None;
    }
    let gdk_window = gtk_window.window()?;
    // SAFETY: 只在显示对象是 GdkX11Display 时调，它的窗口就是 GdkX11Window；指针在调用期间有效。
    Some(unsafe { gdk_x11_get_server_time(gdk_window.as_ptr()) })
}

fn set_wayland_startup_id(display: &gtk::gdk::Display, token: Option<&str>) {
    let owned = match token.map(CString::new) {
        Some(Ok(token)) => Some(token),
        Some(Err(_)) => return,
        None => None,
    };
    let startup_id = owned.as_ref().map_or(std::ptr::null(), |token| token.as_ptr());
    // SAFETY: 只在类型名确认是 GdkWaylandDisplay 后调用，指针在调用期间有效；GDK 自己复制字符串。
    unsafe { gdk_wayland_display_set_startup_notification_id(display.as_ptr(), startup_id) };
}

/// `$XDG_RUNTIME_DIR/<主程序文件名>.activation-token`；运行目录没设或不是绝对路径时为 `None`。
fn token_path() -> Option<PathBuf> {
    let dir = PathBuf::from(std::env::var_os(RUNTIME_DIR_ENV)?);
    if !dir.is_absolute() {
        return None;
    }
    let program = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.file_name().map(|name| name.to_string_lossy().into_owned()))
        .unwrap_or_default();
    Some(dir.join(activation_token::file_name(&program)))
}

/// 同目录下的临时名：`<凭证文件名><后缀><进程号>`。
fn sibling(path: &Path, suffix: &str, pid: u32) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(format!("{suffix}{pid}"));
    path.with_file_name(name)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX))
}
