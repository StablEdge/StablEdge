//! 账号与密钥入口（plan-c-t1b）的桥方法分派：改密码、交密钥卡、个人令牌、改界面语言。
//!
//! `routes.rs` 只加一条 `else if handles(method)` 分支转到这里；方法名、能力串在
//! `protocol::account`。改密码与 `auth.logout` 属于账号那一簇，经登记点 [`super::account_gate`]
//!（StablEdge Me 不编译，按未知方法回，也不列 `auth.change_password`）。
//! 在终端里解钥匙串（`auth.keyring_unlock`，Q-323 甲）解开后要恢复登录，属于账号那一簇，同样经
//! [`super::account_gate`]（本体 `keyring_unlock.rs`）；只有团队版有，StablEdge Me 的解锁随 Linux 对齐稿 L9
//! 另做，这之前不列能力、按未知方法回。

use std::sync::Arc;

use serde_json::Value;

use super::connection::Connection;
use super::protocol::account::{capabilities as caps, methods};
use super::protocol::{codes, BridgeResult};
use super::text::{self, localized};
use super::{account_gate, forge_token, locale_set, secret_cards_exec};

/// 这个宿主列不列 `auth.keyring_unlock`：Linux 纯终端宿主、团队版（见文件头）。
const KEYRING_UNLOCK_LISTED: bool = cfg!(all(target_os = "linux", not(feature = "me")));

/// 归这里分派的方法。
const METHODS: [&str; 6] = [
    methods::AUTH_CHANGE_PASSWORD,
    methods::QUESTION_SECRET_SUBMIT,
    methods::FORGE_TOKEN_URL,
    methods::FORGE_ACCOUNT_ADD,
    methods::UI_LOCALE_SET,
    methods::AUTH_KEYRING_UNLOCK,
];

/// 不分宿主形态都列的能力（`ui_locale.set` 只有纯终端宿主列、`auth.change_password` StablEdge Me 不列，
/// 见 [`capabilities`]）。
const COMMON_CAPABILITIES: [&str; 4] = [
    caps::AUTH_CHANGE_PASSWORD,
    caps::QUESTION_SECRET_INPUT,
    caps::FORGE_TOKEN,
    caps::THREADS_MESSAGES_BEFORE,
];

/// `hello.host.capabilities` 里本支的几项（`host_caps::host_capabilities` 追加进去）。图形版宿主不列
/// `ui_locale.set`：写了偏好图形版前端也不会跟着换（对齐稿 Q5）。`auth.keyring_unlock` 只有 Linux
/// 纯终端宿主列：图形版由系统弹解锁框。
pub(super) fn capabilities() -> Vec<&'static str> {
    let mut list = COMMON_CAPABILITIES.to_vec();
    if !account_gate::CHANGE_PASSWORD_LISTED {
        list.retain(|cap| *cap != caps::AUTH_CHANGE_PASSWORD);
    }
    if crate::host::role::is_terminal_host() {
        list.push(caps::UI_LOCALE_SET);
        if KEYRING_UNLOCK_LISTED {
            list.push(caps::AUTH_KEYRING_UNLOCK);
        }
    }
    list
}

pub(super) fn handles(method: &str) -> bool {
    METHODS.contains(&method)
}

pub(super) async fn dispatch(conn: &Arc<Connection>, method: &str, params: &Value) -> BridgeResult {
    match method {
        methods::AUTH_CHANGE_PASSWORD => account_gate::change_password(conn, params).await,
        methods::QUESTION_SECRET_SUBMIT => secret_cards_exec::submit(conn, params).await,
        methods::FORGE_TOKEN_URL => forge_token::url(params),
        methods::FORGE_ACCOUNT_ADD => forge_token::add(params).await,
        methods::UI_LOCALE_SET => locale_set::set(params),
        methods::AUTH_KEYRING_UNLOCK => account_gate::keyring_unlock(params).await,
        other => Err(localized(
            codes::UNKNOWN_METHOD,
            text::keys::UNKNOWN_METHOD,
            &[("method", other)],
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_account_method_is_routed_here_and_nothing_else() {
        for method in METHODS {
            assert!(handles(method), "{method}");
        }
        assert!(!handles(super::super::protocol::methods::AUTH_LOGIN));
        assert!(!handles("forge.oauth.start"));
    }

    #[test]
    fn capability_literals_match_the_client() {
        // tui `protocol/host_info.rs` 的常量逐字照抄；两边各有一条单测钉住。
        let list = capabilities();
        assert_eq!(
            list.contains(&"auth.change_password"),
            !cfg!(feature = "me")
        );
        for literal in [
            "question.secret_input",
            "forge.token",
            "threads.messages.before",
        ] {
            assert!(list.contains(&literal), "{literal}");
        }
        assert_eq!(
            list.contains(&"ui_locale.set"),
            crate::host::role::is_terminal_host()
        );
        assert_eq!(
            list.contains(&"auth.keyring_unlock"),
            cfg!(all(target_os = "linux", not(feature = "me")))
                && crate::host::role::is_terminal_host()
        );
    }
}
