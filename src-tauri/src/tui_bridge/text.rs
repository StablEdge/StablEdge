//! 桥发给终端的文字（`docs/tui/终端版多语言约定.md` §4）。
//!
//! 错误一律带 `message_key`（完整键）和 `params`，客户端按自己的语言渲染；`message` 由宿主按
//! 界面语言渲染好，第三方客户端直接显示。渲染复用客户端 crate 的 `i18n`（同一份嵌入语言包）。
//!
//! 宿主的界面语言：连上的客户端 `hello` 时、图形版改语言时由 [`super::locale`] 更新；
//! 还没定时按系统语言（单测固定 zh-CN）。

use std::sync::RwLock;

use stabledge_tui_client::i18n;

use super::protocol::BridgeError;

/// 桥自己的文案键（`src/i18n/locales/<lang>/tui.json` 的 `bridge` 组，复用的写全命名空间）。
pub(crate) mod keys {
    /// `{{name}}`：参数名。
    pub const MISSING_PARAM: &str = "tui:bridge.missingParam";
    /// `{{error}}`：JSON 解析错误（英文原文）。
    pub const BAD_JSON: &str = "tui:bridge.badJson";
    pub const BAD_TOKEN: &str = "tui:bridge.badToken";
    /// `{{method}}`。
    pub const UNKNOWN_METHOD: &str = "tui:bridge.unknownMethod";
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const NO_PENDING_LOGIN: &str = "tui:bridge.noPendingLogin";
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const NO_COMPANY: &str = "tui:bridge.noCompany";
    /// 有企业但企业或成员身份全部停用（Q-305：不降级成个人）。
    #[cfg_attr(feature = "me", allow(dead_code))] // 登录专用，StablEdge Me 不编账号簇
    pub const COMPANY_UNAVAILABLE: &str = "tui:bridge.companyUnavailable";
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const BAD_CREDENTIALS: &str = "auth:error.badCredentials";
    #[cfg_attr(feature = "me", allow(dead_code))] // 同上
    pub const UNREACHABLE: &str = "auth:error.serverUnavailable";
    #[cfg_attr(feature = "me", allow(dead_code))] // 同上
    pub const SERVER_BUSY: &str = "tui:bridge.serverBusy";
    #[cfg_attr(feature = "me", allow(dead_code))] // 同上
    pub const LOGIN_INCOMPLETE: &str = "tui:bridge.loginIncomplete";
    /// Linux：没有可用的系统钥匙串（`AUTH_KEYRING_UNAVAILABLE`），同图形版登录页。
    pub const KEYRING_MISSING: &str = "auth:error.keyringMissing";
    /// Linux：系统钥匙串锁着或没建（`AUTH_KEYRING_LOCKED`），同图形版登录页。
    pub const KEYRING_LOCKED: &str = "auth:error.keyringLocked";
    /// `{{seconds}}`。
    #[cfg_attr(feature = "me", allow(dead_code))] // 同上
    pub const THROTTLED: &str = "tui:bridge.throttled";
    /// `{{error}}`：数据库错误原文。
    pub const STORAGE_FAILED: &str = "tui:bridge.storageFailed";
    pub const EFFORT_INVALID: &str = "tui:bridge.effortInvalid";
    /// `{{effort}}`。
    pub const EFFORT_NOT_SUPPORTED: &str = "tui:bridge.effortNotSupported";
    /// `{{effort}}`、`{{allowed}}`（`a / b / c`）。
    pub const EFFORT_UNAVAILABLE: &str = "tui:bridge.effortUnavailable";
    /// `{{model}}`。
    pub const MODEL_UNAVAILABLE: &str = "tui:bridge.modelUnavailable";
    pub const NO_MODEL: &str = "tui:bridge.noModel";
    /// `{{name}}`、`{{allowed}}`。
    #[cfg_attr(feature = "me", allow(dead_code))] // 同上（session_days）
    pub const SESSION_DAYS_INVALID: &str = "tui:bridge.sessionDaysInvalid";
    pub const BAD_THREAD_ID: &str = "tui:bridge.badThreadId";
    /// `{{name}}`。
    pub const NO_SUCH_WORKSPACE: &str = "tui:bridge.noSuchWorkspace";
    pub const EMPTY_MESSAGE: &str = "tui:bridge.emptyMessage";
    pub const NOT_LOGGED_IN: &str = "tui:bridge.notLoggedIn";
    /// 退出登录没清干净（`TUI_BRIDGE_LOGOUT_FAILED`），同图形版。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const LOGOUT_FAILED: &str = "auth:logout.cleanupFailed";
    /// 这条对话正在别处跑一轮（`TUI_BRIDGE_TURN_BUSY`）。
    pub const TURN_BUSY: &str = "tui:bridge.turnBusy";
    /// `{{scope}}`。
    pub const BAD_APPROVAL_SCOPE: &str = "tui:bridge.badApprovalScope";
    /// `{{version}}`、`{{url}}`。
    pub const UPDATE_REQUIRED: &str = "tui:bridge.updateRequired";
    /// npm 装的宿主：`{{version}}`、`{{command}}`（更新命令，原样显示）。
    pub const UPDATE_REQUIRED_NPM: &str = "tui:update.requiredNpm";
    /// 纯终端 zip 解压的宿主：`{{version}}`、`{{url}}`。
    pub const UPDATE_REQUIRED_ZIP: &str = "tui:update.requiredZipWithUrl";
    /// `{{name}}`：参数名。
    pub const VERSION_INVALID: &str = "tui:bridge.versionInvalid";
    /// `{{client}}`、`{{host}}`、`{{min}}`。
    pub const VERSION_TOO_OLD: &str = "tui:bridge.versionTooOld";
    /// `{{client}}`、`{{host}}`。
    pub const VERSION_TOO_NEW: &str = "tui:bridge.versionTooNew";
    pub const PATH_NOT_ABSOLUTE: &str = "tui:bridge.pathNotAbsolute";
    /// `{{path}}`。
    pub const DIR_MISSING: &str = "tui:bridge.dirMissing";
    /// `turn.send.attachments` 不是 `[{path}]` 数组（GUI 壳协议 v1）。
    pub const ATTACHMENTS_INVALID: &str = "tui:bridge.attachmentsInvalid";
    /// 以下三项 `{{path}}`：附件路径不是绝对路径 / 不存在或不是普通文件 / 扩展名不在图片白名单。
    pub const ATTACHMENT_NOT_ABSOLUTE: &str = "tui:bridge.attachmentNotAbsolute";
    pub const ATTACHMENT_NOT_FOUND: &str = "tui:bridge.attachmentNotFound";
    pub const ATTACHMENT_NOT_IMAGE: &str = "tui:bridge.attachmentNotImage";
    /// `{{limit}}`：一轮最多几张。
    pub const ATTACHMENT_TOO_MANY: &str = "tui:bridge.attachmentTooMany";
    /// `{{path}}`、`{{limit}}`（MiB 数）。
    pub const ATTACHMENT_TOO_LARGE: &str = "tui:bridge.attachmentTooLarge";
    /// 图形版收到 `host.shutdown`（`TUI_BRIDGE_UNSUPPORTED`）。
    pub const HOST_SHUTDOWN_UNSUPPORTED: &str = "tui:bridge.hostShutdownUnsupported";
    /// `{{error}}`：纯终端宿主没能开始退出。
    pub const HOST_SHUTDOWN_FAILED: &str = "tui:bridge.hostShutdownFailed";
    /// 纯终端宿主不带屏幕与窗口专注（`TUI_BRIDGE_UNSUPPORTED`）。
    #[cfg(not(feature = "focus-screen"))]
    pub const FOCUS_SCREEN_UNSUPPORTED: &str = "tui:bridge.focusScreenUnsupported";
}

/// 宿主渲染 `message` 用的语言；`None` 表示还没定。
static LOCALE: RwLock<Option<&'static str>> = RwLock::new(None);

/// 记下宿主界面语言（任意标签，映射到支持的语言之一）；返回映射结果。
pub(crate) fn set_locale(tag: &str) -> &'static str {
    let resolved = i18n::resolve_locale(tag);
    *LOCALE.write().unwrap_or_else(|e| e.into_inner()) = Some(resolved);
    resolved
}

/// 当前宿主界面语言。
pub(crate) fn locale() -> &'static str {
    let known = *LOCALE.read().unwrap_or_else(|e| e.into_inner());
    known.unwrap_or_else(fallback_locale)
}

#[cfg(not(test))]
fn fallback_locale() -> &'static str {
    i18n::resolve_locale(&crate::plugin::window::web::title_i18n::system_tag())
}

/// 单测固定 zh-CN，断言不受跑测试的机器语言影响。
#[cfg(test)]
fn fallback_locale() -> &'static str {
    i18n::DEFAULT_LOCALE
}

/// 按宿主界面语言渲染一个键。
pub(crate) fn render(key: &str, params: &[(&str, &str)]) -> String {
    i18n::tf_in(locale(), key, params)
}

/// 宿主只嵌入自己用到的键（`host-i18n`，G4）：万一清单漏了，界面上显示键名本身，
/// 同时每个缺的键写一条 warn，排查时直接看日志。图形版与纯终端宿主启动时各登记一次。
pub(crate) fn install_missing_key_log() {
    i18n::set_missing_key_hook(log_missing_key);
}

fn log_missing_key(key: &str) {
    tracing::warn!(
        key,
        "i18n key missing from host bundle; showing the key itself"
    );
}

/// 带语言键的错误：`message` 按宿主语言渲染，`message_key` / `params` 原样带给客户端。
pub(crate) fn localized(code: &str, key: &str, params: &[(&str, &str)]) -> BridgeError {
    let mut error = BridgeError::new(code, render(key, params));
    error.detail.message_key = Some(key.to_owned());
    error.detail.params = params
        .iter()
        .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
        .collect();
    error
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tui_bridge::protocol::{codes, reply_line};

    #[test]
    fn localized_errors_carry_key_params_and_rendered_message() {
        let error = localized(codes::BAD_REQUEST, keys::MISSING_PARAM, &[("name", "text")]);
        assert_eq!(
            error.detail.message_key.as_deref(),
            Some(keys::MISSING_PARAM)
        );
        assert_eq!(
            error.detail.params,
            vec![("name".to_owned(), "text".to_owned())]
        );
        assert!(error.message.contains("text") && error.message != keys::MISSING_PARAM);
        let line: serde_json::Value =
            serde_json::from_str(&reply_line(1, &Err(error))).expect("json");
        assert_eq!(line["error"]["message_key"], keys::MISSING_PARAM);
        assert_eq!(line["error"]["params"]["name"], "text");
    }

    #[test]
    fn errors_without_key_omit_the_fields() {
        let line: serde_json::Value =
            serde_json::from_str(&reply_line(1, &Err(BridgeError::new(codes::NO_MODEL, "x"))))
                .expect("json");
        assert!(line["error"].get("message_key").is_none());
        assert!(line["error"].get("params").is_none());
    }

    #[test]
    fn reused_namespaces_render_too() {
        for key in [
            keys::BAD_CREDENTIALS,
            keys::KEYRING_MISSING,
            keys::KEYRING_LOCKED,
            keys::LOGOUT_FAILED,
        ] {
            assert_ne!(render(key, &[]), key);
        }
    }
}
