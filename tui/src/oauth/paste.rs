//! 把浏览器地址栏的回调地址粘回来（C6）：提示按 `callback_kind` 选，交给宿主后哪些错留在粘贴框里。
//!
//! 按 Q-268（用户已定）：custom_scheme 插件不注册系统协议；浏览器跳到 `stabledge://…` 时用户把整个地址
//! 粘回来，宿主照旧用 `complete_manual` 校验。同机装了图形版时，浏览器可能把地址交给图形版、
//! 由它直接了结（推 `*.oauth.completed`）；这时再粘贴会回 FLOW_NOT_FOUND，提示别再粘了。

use super::failure_text;
use crate::msg::RemoteError;
use crate::protocol::codes::{OAUTH_FLOW_NOT_FOUND, OAUTH_MANUAL_INVALID};
use crate::protocol::oauth_login::codes::OAUTH_CALLBACK_UNSUPPORTED;
use crate::protocol::oauth_login::CallbackKind;

const PASTE_HINT_KEY: &str = "tui:oauth.pasteHint";
const CUSTOM_SCHEME_HINT_KEY: &str = "tui:oauth.customScheme.hint";
/// 粘贴时这次授权已经不在（多半是图形版那头已经收下了回调、或者过期了）。
const PASTE_FLOW_GONE_KEY: &str = "tui:oauth.paste.flowGone";

/// 粘贴框上面那句提示。
pub fn paste_hint_key(kind: CallbackKind) -> &'static str {
    match kind {
        CallbackKind::CustomScheme => CUSTOM_SCHEME_HINT_KEY,
        CallbackKind::Loopback | CallbackKind::Relay => PASTE_HINT_KEY,
    }
}

/// 交地址回来的这些错不关浮层：地址不对可以改；宿主不收这类回调、或这次已经不在了，
/// 浮层留着说明原因，了结推送到了照常关（已了结的由推送关，用户也可以 Esc）。
pub fn keeps_flow(code: &str) -> bool {
    [
        OAUTH_MANUAL_INVALID,
        OAUTH_CALLBACK_UNSUPPORTED,
        OAUTH_FLOW_NOT_FOUND,
    ]
    .contains(&code)
}

/// 粘贴框下面的错误说明。
pub fn paste_failure_text(error: &RemoteError) -> String {
    if error.code == OAUTH_FLOW_NOT_FOUND {
        return crate::i18n::t(PASTE_FLOW_GONE_KEY);
    }
    failure_text(error)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hint_follows_callback_kind() {
        assert_eq!(
            paste_hint_key(CallbackKind::CustomScheme),
            CUSTOM_SCHEME_HINT_KEY
        );
        assert_eq!(paste_hint_key(CallbackKind::Loopback), PASTE_HINT_KEY);
        assert_eq!(paste_hint_key(CallbackKind::Relay), PASTE_HINT_KEY);
    }

    #[test]
    fn these_errors_keep_the_paste_box() {
        assert!(keeps_flow(OAUTH_MANUAL_INVALID));
        assert!(keeps_flow(OAUTH_CALLBACK_UNSUPPORTED));
        assert!(keeps_flow(OAUTH_FLOW_NOT_FOUND));
        assert!(!keeps_flow("TUI_BRIDGE_UNSUPPORTED"));
    }
}
