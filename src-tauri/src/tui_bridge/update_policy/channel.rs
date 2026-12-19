//! 更新通道（DAB a′，`docs/api/desktop-updates.md`「纯终端独立更新通道（028）」）。
//!
//! - 只有纯终端宿主 `stabledge-host`（不带 `gui` feature 编出来的）查询时带 `role=terminal`；
//!   图形版宿主以终端模式跑时照旧查图形版通道，不带 `role`（编译期区分，不看进程名）。
//! - 纯终端宿主只认回显了 `role: "terminal"` 的应答：没回显（028 之前的 DAB 会静默忽略 `role`，
//!   照图形版回答）或回显别的值，一律当作 `unavailable`：不提示、不强更、不给下载地址。
//! - Linux 纯终端包按包类型（deb / rpm）分开，包类型由 [`terminal_installer_kind`] 给。

use serde_json::Value;

use super::platform::Query;

/// 应答里回显通道的字段名，以及纯终端通道的取值（查询参数同名同值）。
pub(super) const ROLE_FIELD: &str = "role";
pub(super) const ROLE_TERMINAL: &str = "terminal";
/// 包类型的查询参数名，也是 `/artifact` 回显的字段名。
pub(super) const INSTALLER_KIND_FIELD: &str = "installer_kind";
/// `channel` 的三个取值（与 `tui/src/update.rs` 的 `CHANNEL_UNAVAILABLE` 逐字一致）。
const WIRE_TERMINAL: &str = "terminal";
const WIRE_GUI: &str = "gui";
const WIRE_UNAVAILABLE: &str = "unavailable";
/// 桥上 `update` 里通道的字段名。
pub(super) const CHANNEL_FIELD: &str = "channel";

/// 这个宿主走哪条更新通道；`Unavailable` 只会是查询的结果，不会是请求的通道。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Channel {
    /// 纯终端通道（`role=terminal`），只有 `stabledge-host` 走。
    Terminal,
    /// 图形版通道（不带 `role`，DAB 按 `updater` 回答）。
    Gui,
    /// 纯终端宿主没收到 `role: "terminal"` 回显：通道不可用。
    Unavailable,
}

impl Channel {
    /// 桥上 `update.channel` 的取值。
    pub(super) const fn wire_name(self) -> &'static str {
        match self {
            Self::Terminal => WIRE_TERMINAL,
            Self::Gui => WIRE_GUI,
            Self::Unavailable => WIRE_UNAVAILABLE,
        }
    }
}

/// 这个宿主要查的通道：编译期按有没有 `gui` feature 定。
pub(super) const fn requested() -> Channel {
    if cfg!(feature = "gui") {
        Channel::Gui
    } else {
        Channel::Terminal
    }
}

/// Linux 纯终端系统包的包类型（`/policy`、`/artifact` 的 `installer_kind`）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum InstallerKind {
    Deb,
    Rpm,
}

impl InstallerKind {
    const WIRE_DEB: &'static str = "deb";
    const WIRE_RPM: &'static str = "rpm";

    pub(super) const fn wire_name(self) -> &'static str {
        match self {
            Self::Deb => Self::WIRE_DEB,
            Self::Rpm => Self::WIRE_RPM,
        }
    }

    /// 回显的取值 → 包类型；认不出的为 `None`。
    pub(super) fn from_wire(value: &str) -> Option<Self> {
        match value.trim() {
            Self::WIRE_DEB => Some(Self::Deb),
            Self::WIRE_RPM => Some(Self::Rpm),
            _ => None,
        }
    }
}

/// 纯终端包的包类型（平台中立的扩展点）。Windows、macOS 的纯终端包是压缩包，不带包类型，
/// `/artifact` 不传 `installer_kind`，取 zip。
#[cfg(not(target_os = "linux"))]
pub(super) fn terminal_installer_kind() -> Option<InstallerKind> {
    None
}

/// Linux：纯终端宿主读包型标记文件（[`crate::package_identity::detect_kind`]，对齐稿 v2 第 7 节），
/// 标记写 deb / rpm 时返回对应的包类型，读不到返回 `None`（开发构建、自己解压的），DAB 对它一律
/// 回答「没有新版」。图形版宿主走图形版通道，不是纯终端包，也返回 `None`。
#[cfg(target_os = "linux")]
pub(super) fn terminal_installer_kind() -> Option<InstallerKind> {
    if cfg!(feature = "gui") {
        return None;
    }
    installer_kind_of(crate::package_identity::detect_kind())
}

/// 包身份里的包类型 → 纯终端通道的包类型；认不出时没有。
#[cfg(any(target_os = "linux", test))]
fn installer_kind_of(kind: crate::package_identity::PackageKind) -> Option<InstallerKind> {
    use crate::package_identity::PackageKind;
    match kind {
        PackageKind::Deb => Some(InstallerKind::Deb),
        PackageKind::Rpm => Some(InstallerKind::Rpm),
        PackageKind::Unknown => None,
    }
}

/// 策略接口的查询参数补上通道参数：纯终端通道带 `role=terminal`，有包类型时再带
/// `installer_kind`；图形版通道原样不动。
pub(super) fn policy_query(
    mut query: Query,
    channel: Channel,
    installer_kind: Option<InstallerKind>,
) -> Query {
    if channel == Channel::Terminal {
        query.push((ROLE_FIELD, ROLE_TERMINAL.to_owned()));
        if let Some(kind) = installer_kind {
            query.push((INSTALLER_KIND_FIELD, kind.wire_name().to_owned()));
        }
    }
    query
}

/// 应答回显的 `role` 是不是 `value`（没有这个字段、不是字符串都算不是）。
pub(super) fn role_is(response: &Value, value: &str) -> bool {
    response
        .get(ROLE_FIELD)
        .and_then(Value::as_str)
        .map(str::trim)
        == Some(value)
}

/// 按回显定通道：图形版通道不看回显（行为不变）；纯终端通道没回显 `role: "terminal"` 就是
/// `Unavailable`。
pub(super) fn echoed(response: &Value, requested: Channel) -> Channel {
    match requested {
        Channel::Terminal if role_is(response, ROLE_TERMINAL) => Channel::Terminal,
        Channel::Terminal | Channel::Unavailable => Channel::Unavailable,
        Channel::Gui => Channel::Gui,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::package_identity::PackageKind;

    #[test]
    fn package_kind_maps_to_installer_kind() {
        assert_eq!(
            installer_kind_of(PackageKind::Deb),
            Some(InstallerKind::Deb)
        );
        assert_eq!(
            installer_kind_of(PackageKind::Rpm),
            Some(InstallerKind::Rpm)
        );
        assert_eq!(installer_kind_of(PackageKind::Unknown), None);
    }
}
