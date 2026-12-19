//! 系统钥匙串现在能不能用。
//!
//! Linux 上钥匙串是会话总线上的一个服务（GNOME 钥匙串、KWallet）：可能没装、没在跑，
//! 也可能在跑但锁着。`keyring` 库碰到锁着的钥匙串会让系统弹解锁框，并且一直等下去，
//! 所以调它之前先在这里问一遍。这里只读属性，不读写条目，不调解锁，不会弹框；每一问
//! 都有等待上限。结果不缓存，每次现问。
//!
//! 不可用就报错、拒绝保存。唯一的例外在启动时定：无窗口宿主探到不可用，本进程凭据改存本地
//! 文件（见 `backend`），这里之后一律放行、不再探测。不在本机桌面前时那一次探测用
//! [`probe_running_only`]：只问服务已经在不在，**不让总线按需拉起**钥匙串。Windows、macOS 的
//! 钥匙串由系统保证可用，直接放行，不多做任何事。

use crate::security::error::{KeyringLockedReason, KeyringUnavailableReason, SecurityError};

/// 探测结果。只有 Linux 会得到 `Usable` 以外的值。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Availability {
    Usable,
    /// 没有会话总线、总线上没人提供钥匙串服务，或者服务不应答；带一句排查用的原因。
    NoService(String),
    /// 服务在，但还没有别名为 `default` 的钥匙串，或者别名指着的那个钥匙串已经不在了。
    NoDefaultKeyring,
    /// 默认钥匙串锁着。
    Locked,
}

impl Availability {
    pub(crate) fn into_result(self) -> Result<(), SecurityError> {
        match self {
            Self::Usable => Ok(()),
            Self::NoService(detail) => Err(SecurityError::KeyringUnavailable(
                KeyringUnavailableReason::NoService,
                detail,
            )),
            Self::NoDefaultKeyring => Err(SecurityError::KeyringUnavailable(
                KeyringUnavailableReason::NoDefaultKeyring,
                NO_DEFAULT_DETAIL.to_owned(),
            )),
            Self::Locked => Err(SecurityError::KeyringLocked(KeyringLockedReason::Locked)),
        }
    }
}

const NO_DEFAULT_DETAIL: &str = "the keyring service has no default keyring";

/// 问一遍当前桌面会话的钥匙串。
#[cfg(target_os = "linux")]
pub(crate) fn probe() -> Availability {
    linux::probe(None, linux::Activation::StartIfNeeded)
}

/// 只问已经在跑的钥匙串：服务名没人占着就是 `NoService`，不让总线按需拉起。
///
/// 给不在本机桌面前的无窗口宿主用（SSH 含 `ssh -X`、纯控制台；`backend` 启动时一次，`mirror` 存文件时读不到
/// 的条目再问）。这时按需拉起的 gnome-keyring 要么锁着、要么没有默认钥匙串，没有人能解锁；
/// 拉起它还要白等几秒（fedora-pc 实测约 6 秒），并且会在宿主和总线之外多出一个进程。
/// 不拉起就没有这些问题。
#[cfg(target_os = "linux")]
pub(crate) fn probe_running_only() -> Availability {
    linux::probe(None, linux::Activation::RunningOnly)
}

/// 非 Linux 平台不探测。
#[cfg(not(target_os = "linux"))]
pub(crate) fn probe() -> Availability {
    Availability::Usable
}

/// 调系统钥匙串之前先过这一关。凭据存文件时（只有 Linux）总是可用。
pub(crate) fn ensure_usable() -> Result<(), SecurityError> {
    #[cfg(target_os = "linux")]
    {
        if super::backend::uses_files() {
            return Ok(());
        }
    }
    probe().into_result()
}

#[cfg(target_os = "linux")]
pub(super) mod linux {
    use std::time::Duration;

    use dbus::blocking::stdintf::org_freedesktop_dbus::Properties;
    use dbus::blocking::Connection;
    use dbus::channel::Channel;
    use dbus::Path;

    use super::Availability;

    // `pub(crate)` 的几项给 `terminal_unlock` 用（模块本身只对 `keyring` 可见）。
    const BUS_NAME: &str = "org.freedesktop.DBus";
    const BUS_PATH: &str = "/org/freedesktop/DBus";
    const BUS_HAS_OWNER: &str = "NameHasOwner";
    const BUS_ACTIVATABLE: &str = "ListActivatableNames";
    pub(crate) const SECRETS_NAME: &str = "org.freedesktop.secrets";
    pub(crate) const SECRETS_PATH: &str = "/org/freedesktop/secrets";
    pub(crate) const SERVICE_INTERFACE: &str = "org.freedesktop.Secret.Service";
    pub(crate) const SERVICE_READ_ALIAS: &str = "ReadAlias";
    const COLLECTION_INTERFACE: &str = "org.freedesktop.Secret.Collection";
    const COLLECTION_LOCKED: &str = "Locked";
    /// `keyring` 库存取用的就是别名为 `default` 的那个钥匙串。
    pub(crate) const DEFAULT_ALIAS: &str = "default";
    /// 服务用这个路径表示「没有这个别名」。
    pub(crate) const NO_COLLECTION: &str = "/";
    /// 每一问最多等这么久。服务没在跑时总线会按需把它启动起来，要留一点时间。
    const ANSWER_TIMEOUT: Duration = Duration::from_secs(3);

    pub(crate) const REASON_NO_BUS: &str = "no desktop session bus";
    const REASON_BUS_SILENT: &str = "the desktop session bus did not answer";
    const REASON_NO_PROVIDER: &str = "no keyring service is installed or running";
    pub(crate) const REASON_SERVICE_SILENT: &str = "the keyring service did not answer";
    pub(super) const REASON_NOT_RUNNING: &str =
        "no keyring service is running on this bus (not started on purpose)";

    /// 读钥匙串属性出错时，这几个错误名表示根本没人应答（总线或连接自己报的）。
    /// 不在这里面的，是钥匙串服务回的错：服务在，只是那个钥匙串对象不在。
    /// 各家服务回的名字不一样（gnome-keyring 46 回 `UnknownMethod`），所以列的是这一边。
    const NOBODY_ANSWERED: [&str; 6] = [
        "org.freedesktop.DBus.Error.NoReply",
        "org.freedesktop.DBus.Error.Timeout",
        "org.freedesktop.DBus.Error.TimedOut",
        "org.freedesktop.DBus.Error.ServiceUnknown",
        "org.freedesktop.DBus.Error.NameHasNoOwner",
        "org.freedesktop.DBus.Error.Disconnected",
    ];
    /// 总线按需拉起服务失败时，错误名都以这个开头。
    const SPAWN_FAILED_PREFIX: &str = "org.freedesktop.DBus.Error.Spawn.";

    /// 服务没在跑时要不要让总线把它拉起来。
    #[derive(Clone, Copy, PartialEq, Eq)]
    pub(crate) enum Activation {
        StartIfNeeded,
        RunningOnly,
    }

    fn no_service(reason: &str, error: &dbus::Error) -> Availability {
        let detail = error.message().unwrap_or_default();
        Availability::NoService(format!("{reason} ({detail})"))
    }

    /// `address` 给了就连那条总线（测试用），没给就连当前桌面会话的总线。
    fn connect(address: Option<&str>) -> Result<Connection, dbus::Error> {
        let Some(address) = address else {
            return Connection::new_session();
        };
        let mut channel = Channel::open_private(address)?;
        channel.register()?;
        Ok(Connection::from(channel))
    }

    /// 出错的那一问，钥匙串服务有没有应答。拿不到错误名按没应答算。
    pub(crate) fn service_answered(error_name: Option<&str>) -> bool {
        error_name.is_some_and(|name| {
            !NOBODY_ANSWERED.contains(&name) && !name.starts_with(SPAWN_FAILED_PREFIX)
        })
    }

    /// 钥匙串服务已经在跑，或者总线知道怎么把它启动起来。
    pub(crate) fn has_provider(
        bus: &Connection,
        activation: Activation,
    ) -> Result<bool, dbus::Error> {
        let daemon = bus.with_proxy(BUS_NAME, BUS_PATH, ANSWER_TIMEOUT);
        let (running,): (bool,) = daemon.method_call(BUS_NAME, BUS_HAS_OWNER, (SECRETS_NAME,))?;
        if running || activation == Activation::RunningOnly {
            return Ok(running);
        }
        let (startable,): (Vec<String>,) = daemon.method_call(BUS_NAME, BUS_ACTIVATABLE, ())?;
        Ok(startable.iter().any(|name| name == SECRETS_NAME))
    }

    /// 服务只有在 `NameHasOwner` 为假、又允许拉起时，才会被下面的 `ReadAlias` 按需拉起。
    pub(super) fn probe(address: Option<&str>, activation: Activation) -> Availability {
        let bus = match connect(address) {
            Ok(bus) => bus,
            Err(error) => return no_service(REASON_NO_BUS, &error),
        };
        match has_provider(&bus, activation) {
            Ok(true) => {}
            Ok(false) if activation == Activation::RunningOnly => {
                return Availability::NoService(REASON_NOT_RUNNING.to_owned())
            }
            Ok(false) => return Availability::NoService(REASON_NO_PROVIDER.to_owned()),
            Err(error) => return no_service(REASON_BUS_SILENT, &error),
        }
        let service = bus.with_proxy(SECRETS_NAME, SECRETS_PATH, ANSWER_TIMEOUT);
        let collection: Path<'static> =
            match service.method_call(SERVICE_INTERFACE, SERVICE_READ_ALIAS, (DEFAULT_ALIAS,)) {
                Ok((collection,)) => collection,
                Err(error) => return no_service(REASON_SERVICE_SILENT, &error),
            };
        if &*collection == NO_COLLECTION {
            return Availability::NoDefaultKeyring;
        }
        let collection = bus.with_proxy(SECRETS_NAME, collection, ANSWER_TIMEOUT);
        match collection.get::<bool>(COLLECTION_INTERFACE, COLLECTION_LOCKED) {
            Ok(false) => Availability::Usable,
            Ok(true) => Availability::Locked,
            // `default` 别名指着一个服务说不存在的钥匙串：服务是好的，缺的是默认钥匙串。
            Err(error) if service_answered(error.name()) => {
                tracing::debug!(
                    error_name = error.name().unwrap_or_default(),
                    "default keyring alias points at a collection the service does not have"
                );
                Availability::NoDefaultKeyring
            }
            Err(error) => no_service(REASON_SERVICE_SILENT, &error),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_state_maps_to_its_own_error() {
        assert!(Availability::Usable.into_result().is_ok());
        let cases = [
            (Availability::NoService("x".into()), "no_service"),
            (Availability::NoDefaultKeyring, "no_default_keyring"),
            (Availability::Locked, "locked"),
        ];
        for (state, reason) in cases {
            let error = state.into_result().expect_err("not usable");
            assert_eq!(error.keyring_reason(), Some(reason));
        }
    }

    #[cfg(not(target_os = "linux"))]
    #[test]
    fn other_platforms_are_always_usable() {
        assert_eq!(probe(), Availability::Usable);
        assert!(ensure_usable().is_ok());
    }

    /// 这个地址上没有总线：不依赖跑测试的机器上有没有桌面会话。
    #[cfg(target_os = "linux")]
    #[test]
    fn missing_session_bus_counts_as_no_service() {
        const NOWHERE: &str = "unix:path=/nonexistent/stabledge-test-session-bus";
        let found = linux::probe(Some(NOWHERE), linux::Activation::RunningOnly);
        assert!(
            matches!(&found, Availability::NoService(why) if why.starts_with(linux::REASON_NO_BUS)),
            "{found:?}"
        );
    }

    /// 实测（Ubuntu 24.04，gnome-keyring 46.1）：别名指着的钥匙串不在时，读 `Locked` 得到 `UnknownMethod`。
    #[cfg(target_os = "linux")]
    #[test]
    fn an_error_sent_back_by_the_service_counts_as_an_answer() {
        for name in [
            "org.freedesktop.DBus.Error.UnknownMethod",
            "org.freedesktop.DBus.Error.UnknownObject",
            "org.freedesktop.DBus.Error.UnknownInterface",
            "org.freedesktop.Secret.Error.NoSuchObject",
        ] {
            assert!(linux::service_answered(Some(name)), "{name}");
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn silence_or_a_failed_start_is_not_an_answer() {
        for name in [
            "org.freedesktop.DBus.Error.NoReply",
            "org.freedesktop.DBus.Error.Timeout",
            "org.freedesktop.DBus.Error.TimedOut",
            "org.freedesktop.DBus.Error.ServiceUnknown",
            "org.freedesktop.DBus.Error.NameHasNoOwner",
            "org.freedesktop.DBus.Error.Disconnected",
            "org.freedesktop.DBus.Error.Spawn.ChildExited",
        ] {
            assert!(!linux::service_answered(Some(name)), "{name}");
        }
        assert!(!linux::service_answered(None));
    }
}
