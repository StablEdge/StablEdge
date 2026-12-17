//! 协议版本协商：`hello` 的可选参数 `client_protocol_version` 与本宿主的协议版本比较。
//!
//! 只比主版本号（兼容规则见 `docs/桥协议.md`「版本与兼容承诺」：加字段、加方法只升次版本，
//! 所以次版本、修订号不同都能连）：
//! - 客户端主版本 < 最低客户端版本的主版本 → `PROTOCOL_TOO_OLD`（请升级客户端）；
//! - 客户端主版本 > 宿主协议主版本 → `PROTOCOL_TOO_NEW`（请升级 StablEdge）；
//! - 不带这个参数（老客户端）按 [`ASSUMED_CLIENT_VERSION`] 算；带了但不是语义化版本串回 `BAD_REQUEST`。
//!
//! 协商失败时连接随即断开（见 `connection.rs`），客户端不要自动重连。

use semver::Version;
use serde_json::Value;

use super::protocol::{codes, BridgeError, MIN_CLIENT_PROTOCOL_VERSION, PROTOCOL_VERSION};
use super::text::{keys, localized};

/// `hello` 的参数名。
pub(super) const CLIENT_VERSION_PARAM: &str = "client_protocol_version";
/// `hello` 应答、协商失败的 `error` 里带的两个字段名。
pub(super) const PROTOCOL_VERSION_FIELD: &str = "protocol_version";
pub(super) const MIN_CLIENT_VERSION_FIELD: &str = "min_client_protocol_version";
/// 不带版本参数的客户端按这个版本算：协商出现之前的客户端说的都是 1.x。
const ASSUMED_CLIENT_VERSION: &str = "1.0.0";
/// `hello` 的可选参数（1.8.0 起，GUI 壳协议）：`{name, version}`，只进宿主日志。
pub(super) const CLIENT_INFO_PARAM: &str = "client_info";
const CLIENT_INFO_NAME: &str = "name";
const CLIENT_INFO_VERSION: &str = "version";
/// `client_info` 每个字符串最多记多少字节（截在字符边界上）。
pub(super) const CLIENT_INFO_MAX_BYTES: usize = 64;

/// 协商结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Compat {
    Compatible,
    TooOld,
    TooNew,
}

/// 解析语义化版本串（`主.次.修订`，可带预发布 / 构建后缀）；不合法为 `None`。
pub(super) fn parse(raw: &str) -> Option<Version> {
    Version::parse(raw.trim()).ok()
}

/// 纯判定：只比主版本号。
pub(super) fn compat(client: &Version, host: &Version, min_client: &Version) -> Compat {
    if client.major < min_client.major {
        Compat::TooOld
    } else if client.major > host.major {
        Compat::TooNew
    } else {
        Compat::Compatible
    }
}

/// 本宿主的常量版本（单测保证可解析；万一解析不了按 0.0.0，只会让协商更宽松，不会拒掉客户端）。
fn known(raw: &str) -> Version {
    parse(raw).unwrap_or_else(|| Version::new(0, 0, 0))
}

/// 客户端在 `hello` 里报的版本；没报（或 `null`）按 1.x。
fn client_version(params: &Value) -> Result<Version, BridgeError> {
    let raw = match params.get(CLIENT_VERSION_PARAM) {
        None | Some(Value::Null) => ASSUMED_CLIENT_VERSION,
        Some(Value::String(raw)) => raw.as_str(),
        Some(_) => "",
    };
    parse(raw).ok_or_else(|| {
        localized(
            codes::BAD_REQUEST,
            keys::VERSION_INVALID,
            &[("name", CLIENT_VERSION_PARAM)],
        )
    })
}

/// 协商通过后记到连接上的客户端版本（宿主按它分流少数旧行为，见 `conn_account`）；
/// 解析不了时按 [`ASSUMED_CLIENT_VERSION`]，协商那一步已经拦掉了这种情况。
pub(super) fn reported(params: &Value) -> Version {
    client_version(params).unwrap_or_else(|_| known(ASSUMED_CLIENT_VERSION))
}

fn versioned(error: BridgeError) -> BridgeError {
    error
        .with_field(PROTOCOL_VERSION_FIELD, PROTOCOL_VERSION)
        .with_field(MIN_CLIENT_VERSION_FIELD, MIN_CLIENT_PROTOCOL_VERSION)
}

/// 壳在 `hello` 里报的 `client_info`：`(name, version)`，去掉控制字符、各截到
/// [`CLIENT_INFO_MAX_BYTES`]；没给或不是对象为 `None`。只进日志，不影响宿主行为。
pub(super) fn client_info(params: &Value) -> Option<(String, String)> {
    let info = params.get(CLIENT_INFO_PARAM)?.as_object()?;
    let field = |key: &str| {
        let raw = info.get(key).and_then(Value::as_str).unwrap_or_default();
        let clean: String = raw.trim().chars().filter(|c| !c.is_control()).collect();
        clip(&clean, CLIENT_INFO_MAX_BYTES).to_owned()
    };
    Some((field(CLIENT_INFO_NAME), field(CLIENT_INFO_VERSION)))
}

/// 截到最多 `max` 字节，不切开多字节字符。
fn clip(raw: &str, max: usize) -> &str {
    if raw.len() <= max {
        return raw;
    }
    let mut end = max;
    while !raw.is_char_boundary(end) {
        end -= 1;
    }
    &raw[..end]
}

/// `hello` 时调用：版本不兼容或版本串不合法时给出要回的错误。
pub(super) fn negotiate(params: &Value) -> Result<(), BridgeError> {
    let client = client_version(params)?;
    let host = known(PROTOCOL_VERSION);
    let min_client = known(MIN_CLIENT_PROTOCOL_VERSION);
    let verdict = compat(&client, &host, &min_client);
    let client = client.to_string();
    match verdict {
        Compat::Compatible => Ok(()),
        Compat::TooOld => Err(versioned(localized(
            codes::PROTOCOL_TOO_OLD,
            keys::VERSION_TOO_OLD,
            &[
                ("client", &client),
                ("host", PROTOCOL_VERSION),
                ("min", MIN_CLIENT_PROTOCOL_VERSION),
            ],
        ))),
        Compat::TooNew => Err(versioned(localized(
            codes::PROTOCOL_TOO_NEW,
            keys::VERSION_TOO_NEW,
            &[("client", &client), ("host", PROTOCOL_VERSION)],
        ))),
    }
}

/// `hello` 应答里的构建形态字段 `flavor`（me 分支专有，与版本字段一起下发）。
#[path = "flavor_info.rs"]
pub(super) mod flavor_info;

#[cfg(test)]
#[path = "version_tests.rs"]
mod tests;
