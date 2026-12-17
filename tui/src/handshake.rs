//! 握手：`hello` 请求怎么拼（带本客户端的协议版本），以及宿主拒绝版本时给用户看什么。
//!
//! 版本谈不拢（`PROTOCOL_TOO_OLD` / `PROTOCOL_TOO_NEW`）时重试、再起宿主都没用，
//! 所以单独成一类失败：连接流程见到它就停下，在启动屏上照「没连上」的样式给出升级提示。

use serde_json::{json, Value};

use crate::i18n::t;
use crate::protocol::{codes, methods, PROTOCOL_VERSION, UI_LOCALE_FIELD};

/// `hello` 的参数名（宿主 `tui_bridge/version.rs` 同名常量）。
const CLIENT_VERSION_PARAM: &str = "client_protocol_version";
/// 协商失败时 `error` 里带的宿主版本、最低客户端版本。
const HOST_VERSION_FIELD: &str = "protocol_version";
const MIN_CLIENT_VERSION_FIELD: &str = "min_client_protocol_version";

/// 一次握手为什么没成。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Failure {
    /// 没连上、宿主还没起来、令牌过期之类：可以重试或起宿主。
    Retry(String),
    /// 宿主明确拒绝了本客户端的协议版本：不要再试，给用户看这句话。
    Incompatible(String),
}

impl From<String> for Failure {
    fn from(message: String) -> Self {
        Self::Retry(message)
    }
}

impl From<&str> for Failure {
    fn from(message: &str) -> Self {
        Self::Retry(message.to_owned())
    }
}

/// 第一条请求：令牌 + 本客户端的协议版本。
pub(crate) fn hello_request(id: u64, token: &str) -> Value {
    json!({
        "id": id,
        "method": methods::HELLO,
        "params": { "token": token, CLIENT_VERSION_PARAM: PROTOCOL_VERSION },
    })
}

/// 跟宿主的界面语言：`hello` 应答或 `ui_locale_changed` 推送里有 `ui_locale` 就切过去；
/// 老宿主不带时保持按系统语言猜的结果。
pub(crate) fn apply_ui_locale(data: &Value) {
    if let Some(tag) = text(data, UI_LOCALE_FIELD) {
        crate::i18n::set_locale(tag);
    }
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

/// `hello` 成功了，但宿主是另一个形态（团队版 / Me）：给出说明，调用方当作「不配套」停下，
/// 不重试、不起宿主。全屏（`bridge::try_connect`）和 exec / acp（`headless::connect`）都走这里。
pub(crate) fn flavor_mismatch(result: &Value) -> Option<String> {
    crate::flavor::mismatch(result).map(|_| {
        t!(
            "tui:cli.flavorMismatch",
            client = crate::flavor::DATA_DIR_NAME,
            host = crate::bridge::terminal_host_display_name()
        )
    })
}

/// StablEdge Me 宿主要列的能力：模型配置（宿主 `tui_bridge/protocol_me.rs`）。
const ME_MODELS_CAPABILITY: &str = "me.models";

/// 连上的宿主够不够当 Me 终端版的宿主（用户 12-17 定：按能力判断，不按版本号）：`hello.flavor.caps`
/// 明确写了不要账号登录，并且 `hello.host.capabilities` 列了 `me.models`。不够的是没合进终端桥改动的
/// 旧 Me 图形版：发消息还查登录、没有模型配置。
pub(crate) fn serves_me_terminal(result: &Value) -> bool {
    let caps = &result[crate::flavor::FLAVOR_FIELD]["caps"];
    let no_login = caps[crate::flavor::caps::ACCOUNT_LOGIN].as_bool() == Some(false);
    let models = result["host"]["capabilities"]
        .as_array()
        .is_some_and(|list| {
            list.iter()
                .any(|c| c.as_str() == Some(ME_MODELS_CAPABILITY))
        });
    no_login && models
}

/// Me 客户端连上了不够用的 Me 宿主：给出说明（调用方当作「不配套」停下）。团队版不查。
pub(crate) fn unsupported_me_host(result: &Value) -> Option<String> {
    if !cfg!(feature = "me") || serves_me_terminal(result) {
        return None;
    }
    let version = text(result, "app_version").unwrap_or("?");
    Some(t!("tui:cli.meHostUnsupported", version = version))
}

/// `hello` 的应答是不是版本被拒；是就给出给用户看的升级提示。
pub(crate) fn incompatible(reply: &Value) -> Option<String> {
    let error = reply.get("error")?;
    let code = text(error, "code")?;
    let host = text(error, HOST_VERSION_FIELD);
    let min = text(error, MIN_CLIENT_VERSION_FIELD);
    let message = match (code, host, min) {
        (codes::PROTOCOL_TOO_OLD, _, Some(min)) => {
            t!("tui:cli.clientTooOld", client = PROTOCOL_VERSION, min = min)
        }
        (codes::PROTOCOL_TOO_NEW, Some(host), _) => {
            t!("tui:cli.hostTooOld", host = host, client = PROTOCOL_VERSION)
        }
        (codes::PROTOCOL_TOO_OLD | codes::PROTOCOL_TOO_NEW, _, _) => text(error, "message")
            .map(str::to_owned)
            .unwrap_or_else(|| t("tui:cli.versionMismatch")),
        _ => return None,
    };
    if code != codes::PROTOCOL_TOO_OLD {
        return Some(message);
    }
    let how = client_upgrade_hint(crate::update::launched_by_npm());
    // 空格接在后面：重连失败时这句进状态栏，只有一行。
    Some(format!("{message} {how}"))
}

/// 终端版太旧时怎么升级（对齐稿 §7.1 第 7 条）：npm 启动器拉起的给 npm 命令，其余按纯终端 zip。
/// 宿主太旧（`hostTooOld`）不加：zip 和 npm 的宿主与客户端同包同版，太旧的只会是图形版，原文已让升级它。
fn client_upgrade_hint(by_npm: bool) -> String {
    if by_npm {
        t!(
            "tui:cli.upgradeNpm",
            command = crate::update::NPM_UPDATE_COMMAND
        )
    } else {
        t("tui:cli.upgradeZip")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rejected(code: &str, extra: Value) -> Value {
        let mut error = json!({"code": code, "message": "宿主的说法"});
        if let (Some(error), Some(extra)) = (error.as_object_mut(), extra.as_object()) {
            error.extend(extra.clone());
        }
        json!({"id": 0, "error": error})
    }

    #[test]
    fn hello_carries_token_and_protocol_version() {
        let hello = hello_request(0, "假令牌");
        assert_eq!(hello["method"], methods::HELLO);
        assert_eq!(hello["params"]["token"], "假令牌");
        assert_eq!(hello["params"][CLIENT_VERSION_PARAM], PROTOCOL_VERSION);
    }

    #[test]
    fn version_rejections_become_upgrade_hints() {
        let old = rejected(
            codes::PROTOCOL_TOO_OLD,
            json!({"protocol_version": "2.1.0", "min_client_protocol_version": "2.0.0"}),
        );
        let hint = incompatible(&old).unwrap();
        assert!(hint.contains("2.0.0") && hint.contains("终端版升级"));
        let new = rejected(
            codes::PROTOCOL_TOO_NEW,
            json!({"protocol_version": "0.9.0", "min_client_protocol_version": "0.1.0"}),
        );
        let hint = incompatible(&new).unwrap();
        assert!(hint.contains("0.9.0") && hint.contains("升级 StablEdge"));
        assert!(!hint.contains(&client_upgrade_hint(false)), "{hint}");
    }

    #[test]
    fn a_too_old_client_is_told_how_to_upgrade_by_source() {
        let npm = client_upgrade_hint(true);
        assert!(npm.contains(crate::update::NPM_UPDATE_COMMAND), "{npm}");
        let zip = client_upgrade_hint(false);
        assert!(!zip.contains(crate::update::NPM_UPDATE_COMMAND), "{zip}");
        assert_ne!(zip, "tui:cli.upgradeZip");
        let old = rejected(codes::PROTOCOL_TOO_OLD, json!({}));
        let hint = incompatible(&old).unwrap();
        assert!(hint.starts_with("宿主的说法 "), "{hint}");
        assert!(
            hint.ends_with(&client_upgrade_hint(crate::update::launched_by_npm())),
            "{hint}"
        );
    }

    #[test]
    fn rejection_without_versions_falls_back_to_host_message() {
        let bare = rejected(codes::PROTOCOL_TOO_NEW, json!({}));
        assert_eq!(incompatible(&bare).as_deref(), Some("宿主的说法"));
    }

    #[test]
    fn a_host_of_another_flavor_is_reported() {
        let other = if crate::flavor::FLAVOR_NAME == "me" {
            "release"
        } else {
            "me"
        };
        let hello = |name: &str| {
            json!({"flavor": {
                "name": name, "display_name": "x", "data_dir_name": "x", "caps": {}
            }})
        };
        assert_eq!(flavor_mismatch(&hello(crate::flavor::FLAVOR_NAME)), None);
        let hint = flavor_mismatch(&hello(other)).expect("另一个形态");
        assert!(hint.contains(crate::flavor::DATA_DIR_NAME), "{hint}");
    }

    #[test]
    fn a_me_host_serves_the_terminal_only_without_login_and_with_models() {
        let hello = |login: Value, caps: Value| {
            json!({
                "app_version": "0.4.6",
                "flavor": {"name": "me", "display_name": "x",
                           "data_dir_name": "x", "caps": {"account_login": login}},
                "host": {"capabilities": caps},
            })
        };
        assert!(serves_me_terminal(&hello(
            json!(false),
            json!(["x", "me.models"])
        )));
        // 旧 Me 图形版：能力位写了不要登录，但没有 me.models（发消息还查登录）。
        let old = hello(json!(false), json!(["x"]));
        assert!(!serves_me_terminal(&old));
        assert!(!serves_me_terminal(&hello(
            json!(true),
            json!(["me.models"])
        )));
        assert!(!serves_me_terminal(&json!({"flavor": {"caps": {}}})));
        if cfg!(feature = "me") {
            let hint = unsupported_me_host(&old).expect("旧宿主要说明");
            assert!(hint.contains("0.4.6"), "{hint}");
        } else {
            assert_eq!(unsupported_me_host(&old), None);
        }
    }

    #[test]
    fn other_replies_are_not_version_rejections() {
        assert!(incompatible(&json!({"id": 0, "result": {"protocol_version": "1.0.0"}})).is_none());
        let unauthorized = rejected("TUI_BRIDGE_UNAUTHORIZED", json!({}));
        assert!(incompatible(&unauthorized).is_none());
    }

    #[test]
    fn bridge_file_and_hello_ignore_unknown_fields() {
        let dir =
            std::env::temp_dir().join(format!("stabledge-tui-handshake-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("tui-bridge.json");
        let body = json!({"version": 1, "port": 1, "token": "t", "pid": 9, "future_field": [1]});
        std::fs::write(&path, body.to_string()).unwrap();
        let file = crate::bridge::read_bridge_file(&path).expect("unknown fields are ignored");
        assert_eq!(file.token, "t");
        let _ = std::fs::remove_dir_all(&dir);
        let reply = json!({"id": 0, "result": {"protocol_version": "1.3.0", "new_thing": true}});
        assert!(incompatible(&reply).is_none());
    }
}
