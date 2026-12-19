//! macOS 实现：后台线程 `lid-awake` 按设置维护与助手的连接，每 10 秒发一次设置兼报平安
//! （助手 30 秒收不到就恢复睡眠），把最新状态放进内存快照供命令 / 托盘读取。

mod smapp;
mod xpc;

use std::sync::{Condvar, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use super::{
    load_config, save_config, LidAwakeConfig, LidAwakeConfigPatch, LidAwakeState, LidAwakeStatus,
    LidHelperStatus,
};

/// 稳定时报平安的间隔（助手的超时是 30 秒）。
const HEARTBEAT: Duration = Duration::from_secs(10);
/// 等用户允许 / 刚打开时更勤地查，界面能很快跟上。
const SETTLING: Duration = Duration::from_secs(2);
/// 开关打开但助手没登记（被用户在登录项里删掉等）时，自动重新登记的最短间隔。
const REREGISTER_EVERY: Duration = Duration::from_secs(60);
/// 命令改完设置后等后台线程跑完一轮的上限。
const SET_WAIT: Duration = Duration::from_secs(3);
/// 需要 SMAppService：macOS 13（Darwin 22）起。
const MIN_DARWIN_MAJOR: u32 = 22;

struct Inner {
    config: LidAwakeConfig,
    status: LidAwakeStatus,
    generation: u64,
    started: bool,
    shutting_down: bool,
    last_register: Option<Instant>,
}

struct Service {
    inner: Mutex<Inner>,
    /// 唤醒后台线程（设置变了 / 退出）。
    wake: Condvar,
    /// 后台线程跑完一轮。
    ticked: Condvar,
}

fn service() -> &'static Service {
    static SERVICE: OnceLock<Service> = OnceLock::new();
    SERVICE.get_or_init(|| {
        let config = load_config();
        let status = match environment() {
            Ok(_) => base_status(config, LidHelperStatus::Unavailable, LidAwakeState::Off),
            Err(reason) => LidAwakeStatus::unsupported(reason, config),
        };
        Service {
            inner: Mutex::new(Inner {
                config,
                status,
                generation: 0,
                started: false,
                shutting_down: false,
                last_register: None,
            }),
            wake: Condvar::new(),
            ticked: Condvar::new(),
        }
    })
}

fn lock() -> MutexGuard<'static, Inner> {
    service()
        .inner
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 助手的名字都由 App 的 bundle id 推出（正式版 / 内部版各一套，互不冲突）。
struct Names {
    label: String,
    plist: String,
}

fn environment() -> Result<Names, &'static str> {
    if crate::macos_version::darwin_major().is_some_and(|major| major < MIN_DARWIN_MAJOR) {
        return Err("macos_version");
    }
    let bundle = objc2_foundation::NSBundle::mainBundle();
    let is_app = bundle.bundlePath().to_string().ends_with(".app");
    let Some(bundle_id) = bundle.bundleIdentifier().map(|id| id.to_string()) else {
        return Err("unbundled");
    };
    if !is_app {
        return Err("unbundled");
    }
    let label = format!("{bundle_id}.lidhelper");
    Ok(Names {
        plist: format!("{label}.plist"),
        label,
    })
}

fn base_status(config: LidAwakeConfig, helper: LidHelperStatus, state: LidAwakeState) -> LidAwakeStatus {
    LidAwakeStatus {
        supported: true,
        unsupported_reason: None,
        config,
        helper,
        state,
        has_battery: false,
        battery_percent: None,
        on_ac: true,
    }
}

pub fn status() -> LidAwakeStatus {
    lock().status.clone()
}

static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

pub fn start_with_app(app: &tauri::AppHandle) {
    let _ = APP.set(app.clone());
    start();
}

fn broadcast(status: &LidAwakeStatus) {
    use tauri::Emitter;
    if let Some(app) = APP.get() {
        if let Err(error) =
            app.emit(crate::ipc::constants::events::LID_AWAKE_STATUS_CHANGED, status)
        {
            tracing::warn!(%error, "lid-awake: emit status failed");
        }
    }
}

fn start() {
    {
        let mut inner = lock();
        if inner.started || !inner.status.supported {
            return;
        }
        inner.started = true;
    }
    if let Err(error) = std::thread::Builder::new()
        .name("lid-awake".into())
        .spawn(worker)
    {
        tracing::warn!(%error, "lid-awake: failed to spawn worker");
        lock().started = false;
    }
}

pub fn shutdown() {
    let mut inner = lock();
    inner.shutting_down = true;
    service().wake.notify_all();
}

pub fn set(patch: LidAwakeConfigPatch) -> Result<LidAwakeStatus, String> {
    let names = environment().map_err(|reason| format!("lid awake unsupported: {reason}"))?;
    let config = {
        let mut inner = lock();
        let next = inner.config.apply(patch);
        save_config(&next)?;
        inner.config = next;
        next
    };
    if config.enabled
        && matches!(
            smapp::status(&names.plist),
            LidHelperStatus::NotRegistered | LidHelperStatus::NotFound
        )
    {
        // 用户刚打开开关：立刻登记。
        lock().last_register = Some(Instant::now());
        if let Err(error) = smapp::register(&names.plist) {
            tracing::warn!(%error, "lid-awake: register helper failed");
        }
    }
    // 系统不一定弹「已添加后台项目」通知（11-17 实测 BTM 记为 not notified、没有任何提示），
    // 用户不知道要去允许。打开开关时若还要允许，直接带用户去「登录项与扩展」（用户定方案 A）。
    if patch.enabled == Some(true)
        && smapp::status(&names.plist) == LidHelperStatus::RequiresApproval
    {
        tracing::info!("lid-awake: helper requires approval, opening Login Items");
        if let Err(error) = smapp::open_login_items() {
            tracing::warn!(%error, "lid-awake: open Login Items failed");
        }
    }
    start();
    Ok(refresh_and_wait())
}

pub fn open_login_items() -> Result<(), String> {
    environment().map_err(|reason| format!("lid awake unsupported: {reason}"))?;
    smapp::open_login_items()
}

pub fn uninstall() -> Result<LidAwakeStatus, String> {
    let names = environment().map_err(|reason| format!("lid awake unsupported: {reason}"))?;
    {
        let mut inner = lock();
        let next = inner.config.apply(LidAwakeConfigPatch {
            enabled: Some(false),
            ..Default::default()
        });
        save_config(&next)?;
        inner.config = next;
    }
    // 先让后台线程断开连接，再注销（注销会给助手发 SIGTERM，它先恢复睡眠再退出）。
    let _ = refresh_and_wait();
    smapp::unregister(&names.plist)?;
    Ok(refresh_and_wait())
}

/// 菜单栏托盘的「合盖继续工作」勾选项。
pub fn toggle() -> Result<LidAwakeStatus, String> {
    let enabled = lock().config.enabled;
    set(LidAwakeConfigPatch {
        enabled: Some(!enabled),
        ..Default::default()
    })
}

/// 唤醒后台线程并等它跑完一轮（最多 [`SET_WAIT`]），返回最新快照。
fn refresh_and_wait() -> LidAwakeStatus {
    let svc = service();
    let mut inner = lock();
    let target = inner.generation + 1;
    svc.wake.notify_all();
    let deadline = Instant::now() + SET_WAIT;
    while inner.generation < target && inner.started {
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        inner = svc
            .ticked
            .wait_timeout(inner, deadline - now)
            .map(|(guard, _)| guard)
            .unwrap_or_else(|poisoned| poisoned.into_inner().0);
    }
    inner.status.clone()
}

fn worker() {
    let svc = service();
    let mut connection: Option<xpc::Connection> = None;
    loop {
        let (config, shutting_down, last_register) = {
            let inner = lock();
            (inner.config, inner.shutting_down, inner.last_register)
        };
        if shutting_down {
            if let Some(conn) = connection.take() {
                conn.release();
            }
            let mut inner = lock();
            inner.started = false;
            svc.ticked.notify_all();
            return;
        }

        let (status, registered_now) = tick(config, &mut connection, last_register);
        let wait = match status.state {
            LidAwakeState::Starting | LidAwakeState::NeedsApproval | LidAwakeState::HelperUnreachable => {
                SETTLING
            }
            _ => HEARTBEAT,
        };
        let mut inner = lock();
        if registered_now {
            inner.last_register = Some(Instant::now());
        }
        let changed = inner.status != status;
        if changed {
            tracing::info!(state = ?status.state, helper = ?status.helper, "lid-awake: status changed");
            broadcast(&status);
        }
        inner.status = status;
        inner.generation += 1;
        svc.ticked.notify_all();
        if inner.shutting_down {
            continue;
        }
        let _ = svc
            .wake
            .wait_timeout(inner, wait)
            .unwrap_or_else(|poisoned| poisoned.into_inner());
    }
}

/// 跑一轮：返回状态，以及这轮是否重新登记过助手。
fn tick(
    config: LidAwakeConfig,
    connection: &mut Option<xpc::Connection>,
    last_register: Option<Instant>,
) -> (LidAwakeStatus, bool) {
    let names = match environment() {
        Ok(names) => names,
        Err(reason) => {
            *connection = None;
            return (LidAwakeStatus::unsupported(reason, config), false);
        }
    };
    let mut helper = smapp::status(&names.plist);

    if !config.enabled {
        if let Some(conn) = connection.take() {
            let _ = conn.set(&config);
        }
        return (base_status(config, helper, LidAwakeState::Off), false);
    }

    let mut registered_now = false;
    if matches!(helper, LidHelperStatus::NotRegistered | LidHelperStatus::NotFound)
        && last_register.is_none_or(|at| at.elapsed() >= REREGISTER_EVERY)
    {
        registered_now = true;
        match smapp::register(&names.plist) {
            Ok(after) => helper = after,
            Err(error) => tracing::warn!(%error, "lid-awake: re-register helper failed"),
        }
    }

    match helper {
        LidHelperStatus::Enabled => {}
        LidHelperStatus::Unavailable => {
            *connection = None;
            return (
                LidAwakeStatus::unsupported("macos_version", config),
                registered_now,
            );
        }
        _ => {
            *connection = None;
            return (
                base_status(config, helper, LidAwakeState::NeedsApproval),
                registered_now,
            );
        }
    }

    if connection.is_none() {
        match xpc::Connection::open(&names.label) {
            Ok(conn) => *connection = Some(conn),
            Err(error) => {
                tracing::warn!(%error, "lid-awake: open helper connection failed");
                return (
                    base_status(config, helper, LidAwakeState::HelperUnreachable),
                    registered_now,
                );
            }
        }
    }
    let reply = connection.as_ref().map(|conn| conn.set(&config));
    match reply {
        Some(Ok(reply)) => {
            let state = match reply.state.as_str() {
                "active" => LidAwakeState::Active,
                "paused_battery" => LidAwakeState::PausedBattery,
                "paused_thermal" => LidAwakeState::PausedThermal,
                _ => LidAwakeState::Starting,
            };
            let mut status = base_status(config, helper, state);
            status.has_battery = reply.has_battery;
            status.battery_percent = reply.battery;
            status.on_ac = reply.on_ac;
            (status, registered_now)
        }
        _ => {
            // 连接被拒（签名不符）或助手异常：丢掉连接，下轮重连。
            *connection = None;
            (
                base_status(config, helper, LidAwakeState::HelperUnreachable),
                registered_now,
            )
        }
    }
}
