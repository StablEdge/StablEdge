//! 在终端里输钥匙串密码解锁（Q-323 甲，用户 12-02 定；只在 Linux）。
//!
//! 纯终端宿主不在本机桌面前时（SSH、纯控制台），钥匙串锁着就没人能点解锁框，启动时改存凭据文件
//! （见 `backend`）；以前只存在钥匙串里的会话这时读不到。这里让用户在终端里输钥匙串密码（一般就是
//! 桌面登录密码）把它解开：解开后 `mirror` 把钥匙串里的会话抄进凭据文件，宿主接着恢复上次的登录
//! （`tui_bridge/session_resume.rs`，由 `tui_bridge/keyring_unlock.rs` 接着调）。存放处不变，仍是文件，下次 SSH 进来直接读文件、不用再解。
//!
//! 只有 GNOME 钥匙串能这样解：用它在 `/org/freedesktop/secrets` 上的私有接口
//! `UnlockWithMasterPassword`。KWallet 等别的服务没有对应接口，退回「提示一句、请重新登录」（丙）。
//!
//! - 能不能解（[`offer`]）：`backend` 启动时定了存文件之后算一次（[`note_startup`]），放在内存里；
//!   `auth.status` 和每 2 秒一次的登录态轮询只读它，不走 D-Bus。服务在跑（锁着）就内省一次，看有没有
//!   那个私有接口；没在跑、但总线能按需拉起，就先给 [`UnlockOffer::Terminal`]，真解时发现不支持再改成
//!   [`UnlockOffer::Unsupported`]。
//! - 解（[`unlock`]）：连会话总线，读 `default` 别名（服务没在跑时总线据此把它拉起来，留够时间），开一个
//!   `plain` 会话把密码交过去，关掉会话，再只问在跑的服务看默认钥匙串还锁不锁：不锁算成功，仍锁着算
//!   密码不对。`plain` 和 `keyring` 库存取凭据用的一样，会话总线的套接字只有本人能连。
//! - 密码只在调用期间由调用方放在 `Zeroizing` 里，这里只借用，不进日志、错误和 trace；D-Bus 库自己的
//!   消息缓冲区清不到。
//! - 同一时间只解一次；连错 [`tries::MAX_WRONG`] 次冷却 [`tries::COOLDOWN`]，解开后清零。防的是手滑连按：能连上桥
//!   的就是本用户，本来就能直接调总线。
//! - 按需拉起的钥匙串服务在 SSH 断开后照旧在跑，解开的状态一直保持到它退出（和桌面登录时起的是同一个）。

mod tries;

use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use dbus::arg::{RefArg, Variant};
use dbus::blocking::Connection;
use dbus::Path;

use super::super::availability::linux::{self as bus, Activation};
use super::super::availability::{probe_running_only, Availability};
use tries::{InFlight, WrongTries};

/// GNOME 钥匙串的私有接口与解锁方法。
const GNOME_INTERFACE: &str = "org.gnome.keyring.InternalUnsupportedGuiltRiddenInterface";
const GNOME_UNLOCK: &str = "UnlockWithMasterPassword";
const INTROSPECTABLE: &str = "org.freedesktop.DBus.Introspectable";
const INTROSPECT: &str = "Introspect";
const OPEN_SESSION: &str = "OpenSession";
/// 明文会话通道（与 `keyring` 库存取凭据时一致）。
const PLAIN_ALGORITHM: &str = "plain";
const SESSION_INTERFACE: &str = "org.freedesktop.Secret.Session";
const SESSION_CLOSE: &str = "Close";
const SECRET_CONTENT_TYPE: &str = "text/plain";
/// 服务回这几个错，说明它不认这个接口或方法（不是 GNOME 钥匙串）。
const NOT_SUPPORTED_ERRORS: [&str; 3] = [
    "org.freedesktop.DBus.Error.UnknownMethod",
    "org.freedesktop.DBus.Error.UnknownInterface",
    "org.freedesktop.DBus.Error.UnknownObject",
];
/// 启动时内省一次的上限（同 `availability` 每一问的上限）。
const STARTUP_TIMEOUT: Duration = Duration::from_secs(3);
/// 解锁时每一问的上限：服务没在跑时第一问要等总线把它拉起来（fedora-pc 实测约 6 秒）。
const CALL_TIMEOUT: Duration = Duration::from_secs(20);

const REASON_NO_DEFAULT: &str = "the keyring service has no default keyring";

/// 能不能在终端里解锁。`as_str` 的值进桥协议 `credential_store.keyring_unlock`，不要改。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum UnlockOffer {
    /// 可以在终端里输钥匙串密码解锁（GNOME 钥匙串）。
    Terminal,
    /// 钥匙串锁着，但只能在桌面上解锁：读不到以前的登录，只能重新登录（丙）。
    Unsupported,
}

impl UnlockOffer {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Terminal => "terminal",
            Self::Unsupported => "unsupported",
        }
    }
}

/// 解锁没成的几种情形。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum UnlockError {
    /// 已经有一次在解。
    Busy,
    /// 连错太多次，还要等这么久。
    Cooldown(Duration),
    /// 密码不对（交过去以后默认钥匙串仍锁着）。
    WrongPassword,
    /// 这种钥匙串不能在终端里解（不是 GNOME 钥匙串），或者现在没有可解的。
    Unsupported,
    /// 没有会话总线、服务没起来或不应答、没有默认钥匙串；带一句排查用的原因（不含密码）。
    Failed(String),
}

static OFFER: Mutex<Option<UnlockOffer>> = Mutex::new(None);
static WRONG: Mutex<WrongTries> = Mutex::new(WrongTries::new());

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 现在能不能在终端里解锁；没有就是 `None`（钥匙串能用、没有钥匙串、已经解开或不是纯终端宿主）。
pub(crate) fn offer() -> Option<UnlockOffer> {
    *locked(&OFFER)
}

fn set_offer(value: Option<UnlockOffer>) {
    *locked(&OFFER) = value;
}

/// 启动时定了存文件之后调一次（只在纯终端宿主、不在本机桌面前时，见 `backend::choose`）。
/// `found` 是那次只问在跑服务的探测结果。
pub(super) fn note_startup(found: &Availability) {
    let started = Instant::now();
    let offer = startup_offer(found, running_has_gnome_interface, keyring_startable);
    set_offer(offer);
    let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    tracing::info!(
        offer = offer.map_or("none", UnlockOffer::as_str),
        elapsed_ms,
        "钥匙串能不能在终端里解锁（启动时定一次）"
    );
}

/// 启动时的判定：在跑且锁着时看它有没有 GNOME 的私有接口（问不到按有算，真解时再定）；没在跑时看总线
/// 能不能按需拉起；能用、没有默认钥匙串都不用解。
pub(crate) fn startup_offer(
    found: &Availability,
    gnome_interface: impl FnOnce() -> Option<bool>,
    startable: impl FnOnce() -> bool,
) -> Option<UnlockOffer> {
    match found {
        Availability::Locked => Some(match gnome_interface() {
            Some(false) => UnlockOffer::Unsupported,
            Some(true) | None => UnlockOffer::Terminal,
        }),
        Availability::NoService(_) => startable().then_some(UnlockOffer::Terminal),
        Availability::Usable | Availability::NoDefaultKeyring => None,
    }
}

/// 在跑的钥匙串服务有没有 GNOME 的私有接口；问不到是 `None`。
fn running_has_gnome_interface() -> Option<bool> {
    let introspected = Connection::new_session().and_then(|bus| {
        let service = bus.with_proxy(bus::SECRETS_NAME, bus::SECRETS_PATH, STARTUP_TIMEOUT);
        let (xml,): (String,) = service.method_call(INTROSPECTABLE, INTROSPECT, ())?;
        Ok(xml)
    });
    match introspected {
        Ok(xml) => Some(xml.contains(GNOME_INTERFACE)),
        Err(error) => {
            tracing::debug!(
                error_name = error.name().unwrap_or_default(),
                "内省钥匙串服务失败，先按能在终端里解锁算"
            );
            None
        }
    }
}

/// 钥匙串服务没在跑，但总线知道怎么把它拉起来（只问，不拉起）。
fn keyring_startable() -> bool {
    Connection::new_session()
        .and_then(|bus| bus::has_provider(&bus, Activation::StartIfNeeded))
        .unwrap_or(false)
}

/// 用钥匙串密码解开默认钥匙串（会阻塞到解完，最多几十秒；在阻塞线程里调）。
/// 成功后「不能用」的记录清掉、[`offer`] 变成 `None`；调用方接着补删待删条目、恢复登录。
pub(crate) fn unlock(password: &str) -> Result<(), UnlockError> {
    let _in_flight = InFlight::acquire().ok_or(UnlockError::Busy)?;
    if let Some(wait) = locked(&WRONG).wait_left(Instant::now()) {
        return Err(UnlockError::Cooldown(wait));
    }
    if offer() != Some(UnlockOffer::Terminal) {
        return Err(UnlockError::Unsupported);
    }
    let outcome = send_password(password.as_bytes()).and_then(|()| verdict(probe_running_only()));
    settle(&outcome, Instant::now());
    outcome
}

/// 记下这次的结果：成了清零、收起 offer；密码不对记一次；发现不支持就改成只能重新登录。
fn settle(outcome: &Result<(), UnlockError>, now: Instant) {
    match outcome {
        Ok(()) => {
            locked(&WRONG).reset();
            set_offer(None);
            super::mirror::forget_unusable();
            tracing::info!("钥匙串已在终端里解开");
        }
        Err(UnlockError::WrongPassword) => {
            locked(&WRONG).fail(now);
            tracing::info!("终端解锁钥匙串：密码不对");
        }
        Err(UnlockError::Unsupported) => {
            set_offer(Some(UnlockOffer::Unsupported));
            tracing::info!("钥匙串服务不支持在终端里解锁，只能重新登录");
        }
        Err(UnlockError::Failed(reason)) => {
            tracing::warn!(reason = reason.as_str(), "终端解锁钥匙串失败");
        }
        Err(UnlockError::Busy | UnlockError::Cooldown(_)) => {}
    }
}

/// 把密码交给钥匙串服务。服务应答了「密码不对」之类的错，由随后的探测定；不认这个接口算不支持；
/// 没人应答算失败。
fn send_password(secret: &[u8]) -> Result<(), UnlockError> {
    let bus = Connection::new_session().map_err(failed(bus::REASON_NO_BUS))?;
    let service = bus.with_proxy(bus::SECRETS_NAME, bus::SECRETS_PATH, CALL_TIMEOUT);
    let (collection,): (Path<'static>,) = service
        .method_call(
            bus::SERVICE_INTERFACE,
            bus::SERVICE_READ_ALIAS,
            (bus::DEFAULT_ALIAS,),
        )
        .map_err(failed(bus::REASON_SERVICE_SILENT))?;
    if &*collection == bus::NO_COLLECTION {
        return Err(UnlockError::Failed(REASON_NO_DEFAULT.to_owned()));
    }
    let (_, session): (Variant<Box<dyn RefArg>>, Path<'static>) = service
        .method_call(
            bus::SERVICE_INTERFACE,
            OPEN_SESSION,
            (PLAIN_ALGORITHM, Variant(String::new())),
        )
        .map_err(failed(bus::REASON_SERVICE_SILENT))?;
    let no_parameters: &[u8] = &[];
    let master = (session.clone(), no_parameters, secret, SECRET_CONTENT_TYPE);
    let sent: Result<(), dbus::Error> =
        service.method_call(GNOME_INTERFACE, GNOME_UNLOCK, (collection, master));
    close_session(&bus, session);
    match sent {
        Ok(()) => Ok(()),
        Err(error) => call_error_verdict(error.name(), error.message()),
    }
}

/// 解锁调用报错时怎么算。
pub(crate) fn call_error_verdict(
    name: Option<&str>,
    message: Option<&str>,
) -> Result<(), UnlockError> {
    if name.is_some_and(|name| NOT_SUPPORTED_ERRORS.contains(&name)) {
        return Err(UnlockError::Unsupported);
    }
    if bus::service_answered(name) {
        // GNOME 密码不对时回它自己的错；是不是真没解开看随后的探测。
        return Ok(());
    }
    let silent = bus::REASON_SERVICE_SILENT;
    let detail = message.unwrap_or_default();
    Err(UnlockError::Failed(format!("{silent} ({detail})")))
}

/// 交完密码以后再问一遍（只问在跑的服务）：不锁算成功，仍锁着算密码不对。
pub(crate) fn verdict(found: Availability) -> Result<(), UnlockError> {
    match found {
        Availability::Usable => Ok(()),
        Availability::Locked => Err(UnlockError::WrongPassword),
        Availability::NoDefaultKeyring => Err(UnlockError::Failed(REASON_NO_DEFAULT.to_owned())),
        Availability::NoService(reason) => Err(UnlockError::Failed(reason)),
    }
}

fn failed(reason: &'static str) -> impl FnOnce(dbus::Error) -> UnlockError {
    move |error| {
        let detail = error.message().unwrap_or_default();
        UnlockError::Failed(format!("{reason} ({detail})"))
    }
}

/// 关掉交密码用的会话；关不掉服务那边也会在连接断开时收走，只记一行。
fn close_session(bus: &Connection, session: Path<'static>) {
    let proxy = bus.with_proxy(bus::SECRETS_NAME, session, CALL_TIMEOUT);
    let closed: Result<(), dbus::Error> = proxy.method_call(SESSION_INTERFACE, SESSION_CLOSE, ());
    if let Err(error) = closed {
        tracing::debug!(
            error_name = error.name().unwrap_or_default(),
            "关钥匙串会话失败"
        );
    }
}

#[cfg(test)]
#[path = "terminal_unlock_tests.rs"]
mod tests;
