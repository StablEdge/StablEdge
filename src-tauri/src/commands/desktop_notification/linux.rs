//! Linux 系统通知：整个应用只用一条常驻的会话总线连接发所有通知。
//!
//! GNOME 46 的通知服务对一个应用只建一个来源，盯着建来源时那条通知的发送方连接，连接一断就把这个应用
//! 还留着的通知整批删掉；`CloseNotification` 也只认当初发这条的连接。所以不能一条通知一条连接
//! （tauri-plugin-notification 和 notify-rust 都是发完就断，应用开着时通知一条都看不见），而是由一条后台
//! 线程拿着唯一的连接活到应用退出：发通知、满了关最早的一条、收点击（`ActionInvoked` 的 `default`）和
//! 关闭（`NotificationClosed`）都在这条连接上。
//!
//! 用的是已有的 `dbus` 直接依赖（libdbus 阻塞接口），不新增依赖。

use super::held::{admit_held, release_held, HELD_MAX};
use super::{on_activated, DesktopNotifyTarget};
use crate::notify::request::NotifyRequest;
use dbus::arg::PropMap;
use dbus::blocking::Connection;
use dbus::message::MatchRule;
use dbus::Message;
use std::collections::{HashMap, VecDeque};
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::Duration;
use tauri::AppHandle;

const SERVICE: &str = "org.freedesktop.Notifications";
const PATH: &str = "/org/freedesktop/Notifications";
const CALL_TIMEOUT: Duration = Duration::from_secs(5);
/// 后台线程每轮等总线消息的最长时间；也是新通知最多晚发多久。
const POLL: Duration = Duration::from_millis(250);

struct Job {
    title: String,
    body: String,
    view_label: Option<String>,
    owner: String,
    target: Option<DesktopNotifyTarget>,
}

/// 还留在列表里的通知：先发的在前，以及点击时要回到的归属窗口和目标。
#[derive(Default)]
struct Held {
    order: VecDeque<u32>,
    routes: HashMap<u32, (String, Option<DesktopNotifyTarget>)>,
}

static JOBS: OnceLock<Sender<Job>> = OnceLock::new();

fn lock(held: &Mutex<Held>) -> MutexGuard<'_, Held> {
    held.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 把通知交给后台线程发；线程第一次用时才起。线程起不来或总线断了，返回错误、只进日志。
pub(super) fn show(
    app: &AppHandle,
    owner: &str,
    request: &NotifyRequest,
) -> Result<(), String> {
    let jobs = JOBS.get_or_init(|| {
        let (sender, receiver) = mpsc::channel();
        let app = app.clone();
        let started = std::thread::Builder::new()
            .name("desktop-notify".into())
            .spawn(move || run(app, receiver));
        if let Err(error) = started {
            tracing::warn!(target: "desktop_notification", %error, "notify thread failed to start");
        }
        sender
    });
    jobs.send(Job {
        title: request.title.clone(),
        body: request.body.clone(),
        view_label: request.view_label.clone(),
        owner: owner.to_owned(),
        target: request.target.clone(),
    })
    .map_err(|_| "notification service unavailable".to_owned())
}

fn run(app: AppHandle, jobs: Receiver<Job>) {
    let bus = match Connection::new_session() {
        Ok(bus) => bus,
        Err(error) => {
            tracing::warn!(target: "desktop_notification", %error, "session bus unavailable");
            return;
        }
    };
    let held = Arc::new(Mutex::new(Held::default()));
    if let Err(error) = watch(&bus, &app, &held) {
        tracing::warn!(target: "desktop_notification", %error, "watch signals failed");
        return;
    }
    loop {
        loop {
            match jobs.try_recv() {
                Ok(job) => notify(&bus, &held, job),
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => return,
            }
        }
        if let Err(error) = bus.process(POLL) {
            tracing::warn!(target: "desktop_notification", %error, "session bus lost");
            return;
        }
    }
}

/// 两条规则都限定发送方是通知服务：GNOME 上同一个信号会来两份（通知服务单发一份、`org.gnome.Shell`
/// 广播一份，系统集成 11-26 实测每条 `NotificationClosed` 都收到两次）。点击另外按 id 取走归属，再来一份也只回一次窗口。
fn watch(bus: &Connection, app: &AppHandle, held: &Arc<Mutex<Held>>) -> Result<(), dbus::Error> {
    let clicked = Arc::clone(held);
    let app = app.clone();
    bus.add_match(
        MatchRule::new_signal(SERVICE, "ActionInvoked").with_sender(SERVICE),
        move |(id, action): (u32, String), _: &Connection, _: &Message| {
            if action == "default" {
                let route = {
                    let mut held = lock(&clicked);
                    release_held(&mut held.order, id);
                    held.routes.remove(&id)
                };
                if let Some((owner, target)) = route {
                    on_activated(&app, &owner, target.as_ref());
                }
            }
            true
        },
    )?;
    let closed = Arc::clone(held);
    bus.add_match(
        MatchRule::new_signal(SERVICE, "NotificationClosed").with_sender(SERVICE),
        move |(id, _reason): (u32, u32), _: &Connection, _: &Message| {
            forget(&mut lock(&closed), id);
            true
        },
    )?;
    Ok(())
}

fn forget(held: &mut Held, id: u32) {
    release_held(&mut held.order, id);
    held.routes.remove(&id);
}

/// 应用名和图标名都取可执行文件名（与 plugin 的 `auto_icon` 一致）。
fn app_name() -> String {
    std::env::current_exe()
        .ok()
        .and_then(|exe| {
            exe.file_stem()
                .map(|stem| stem.to_string_lossy().into_owned())
        })
        .unwrap_or_else(|| crate::sidecar::bin_names::LINUX_MAIN_PROGRAM.to_owned())
}

fn notify(bus: &Connection, held: &Mutex<Held>, job: Job) {
    let service = bus.with_proxy(SERVICE, PATH, CALL_TIMEOUT);
    let name = app_name();
    let actions = vec!["default", job.view_label.as_deref().unwrap_or("")];
    let reply: Result<(u32,), dbus::Error> = service.method_call(
        SERVICE,
        "Notify",
        (
            name.as_str(),
            0u32,
            name.as_str(),
            job.title.as_str(),
            job.body.as_str(),
            actions,
            PropMap::new(),
            -1i32,
        ),
    );
    let id = match reply {
        Ok((id,)) => id,
        Err(error) => {
            tracing::warn!(target: "desktop_notification", %error, "failed to show notification");
            return;
        }
    };
    let evicted = {
        let mut held = lock(held);
        held.routes.insert(id, (job.owner, job.target));
        admit_held(&mut held.order, id, HELD_MAX)
    };
    let Some(oldest) = evicted else {
        return;
    };
    tracing::info!(target: "desktop_notification", oldest, "too many held; closing oldest");
    let closed: Result<(), dbus::Error> =
        service.method_call(SERVICE, "CloseNotification", (oldest,));
    if let Err(error) = closed {
        tracing::warn!(target: "desktop_notification", %error, oldest, "close oldest failed");
    }
    lock(held).routes.remove(&oldest);
}
