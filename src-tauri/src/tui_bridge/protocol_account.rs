//! 账号与密钥入口（plan-c-t1b）的桥协议常量：方法名、错误码、能力串、客户端版本门槛。
//!
//! 经 `protocol.rs` 的一行 `pub use` 挂成 `protocol::account`，调用方写 `protocol::account::codes::…`。
//! 每个常量上的 `///` 注释同 `protocol.rs` 的写法（错误码注释里以「处理：」开头的一行是客户端怎么处理），
//! 生成器改为扫描 `tui_bridge/protocol*.rs` 后进 `docs/桥协议.md`。错误码登记在 `docs/error-codes.md` §73。
//!
//! 涉及密码、密钥值、令牌的方法：值不进日志、不进错误文本（`message` 由桥按自己的文案键重新生成），
//! 宿主取出后立即放进 `Zeroizing`。

/// 客户端协议版本不低于它，宿主才回 `auth.login` 的 `needs_password_change` 分支、才在 `turn.answer`
/// 里收口已登记的密钥卡；更旧的客户端行为不变（对齐稿 t1b §1.1）。
pub(super) const CLIENT_PROTOCOL_SECRET_CARDS: &str = "1.5.0";

/// 方法名。
pub(super) mod methods {
    /// 改密码：`{old_password, new_password}` → `{password_changed, revoked_other_sessions, next, status?, needs_company?}`，`next` 取 `signed_in` / `needs_company` / `relogin`。用于 `auth.login` 回了 `needs_password_change` 的连接，或宿主会话带改密标志时。宿主在 `hello.host.capabilities` 列 `auth.change_password`。
    pub const AUTH_CHANGE_PASSWORD: &str = "auth.change_password";
    /// 提交一道已登记的密钥类题：`{question_id, sub_id, action, values?, group?, username?, password?}`，`action` 取 `save` / `delete` / `allow` / `decline`（另有 `check_group` 只做组容量预检、不了结）→ `{marker, submitted, accepted}`。值只写进本机保管处，不回模型。宿主列 `question.secret_input`。
    pub const QUESTION_SECRET_SUBMIT: &str = "question.secret_submit";
    /// 代码托管平台的个人令牌创建页：`{platform, host?, allow_insecure_http?}` → `{url, host, device_flow}`；不联网、不开浏览器。宿主列 `forge.token`。
    pub const FORGE_TOKEN_URL: &str = "forge.token.url";
    /// 用个人令牌连接代码托管账号：`{platform, host, token, allow_insecure_http?}` → 账号信息（不含令牌）；失败原样回 `FORGE_*`。宿主列 `forge.token`。
    pub const FORGE_ACCOUNT_ADD: &str = "forge.account.add";
    /// 改界面语言：`{locale}`（`system` 或支持的语言之一）→ `{ui_locale}`，随即广播 `ui_locale_changed`。只有纯终端宿主列 `ui_locale.set`，图形版回 `TUI_BRIDGE_UNSUPPORTED`。
    pub const UI_LOCALE_SET: &str = "ui_locale.set";
    /// 在终端里解开系统钥匙串（Q-323 甲，只在 Linux）：`{password}` → `{unlocked: true}`，解开后宿主接着恢复上次的登录：回应答前 `auth.status` 的 `restore` 已置为 `pending`，恢复成了推 `auth_changed`；没成时 `restore` 变成 `none` / `failed` 但不推事件，客户端拿到应答后轮询 `auth.status`，直到 `logged_in` 或 `restore` 不是 `pending`（宿主连不上服务器时最多重试约 50 秒）。只在没登录、`credential_store.keyring_unlock` 为 `terminal` 时用。密码不对或没解开回 `TUI_BRIDGE_LOGIN_FAILED`，连错冷却回 `TUI_BRIDGE_LOGIN_THROTTLED`（带 `retry_after_seconds`），只能在桌面上解、此刻不用解或已登录回 `TUI_BRIDGE_UNSUPPORTED`。只有 Linux 纯终端宿主列 `auth.keyring_unlock`。
    pub const AUTH_KEYRING_UNLOCK: &str = "auth.keyring_unlock";
}

/// 错误码（`TUI_BRIDGE_` 开头，§73）。
pub(super) mod codes {
    /// `auth.login` 碰到要先改密码的账号，而客户端协议版本低于 1.5.0（不认 `needs_password_change`）。
    /// 处理：把 `message` 给用户看（升级终端版，或在图形版里改密码）。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const PASSWORD_CHANGE_REQUIRED: &str = "TUI_BRIDGE_PASSWORD_CHANGE_REQUIRED";
    /// `auth.change_password` 的旧密码不对（服务端业务码 4201，不是会话过期）。
    /// 处理：只清空旧密码框，让用户重输。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const PASSWORD_OLD_WRONG: &str = "TUI_BRIDGE_PASSWORD_OLD_WRONG";
    /// 新旧密码有空的，或服务端说缺字段（4209）；`params.field` 是缺的那一栏（只有名字）。
    /// 处理：标出缺的那一栏。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const PASSWORD_FIELDS_REQUIRED: &str = "TUI_BRIDGE_PASSWORD_FIELDS_REQUIRED";
    /// 改成功了，但服务端仍要求改密码。
    /// 处理：停在改密页，提示再改一次。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const PASSWORD_STILL_REQUIRED: &str = "TUI_BRIDGE_PASSWORD_STILL_REQUIRED";
    /// 改密码没成功：其他业务错误（`params.detail` 只有服务端的业务码），或连不上服务器（`message_key` 为 `tui:bridge.password.network`，另带 `retryable: true`）。
    /// 处理：把 `message` 给用户看；带 `retryable` 时可以让用户稍后再提交。
    #[cfg_attr(feature = "me", allow(dead_code))] // 改密专用，StablEdge Me 不编（account_gate）
    pub const PASSWORD_CHANGE_FAILED: &str = "TUI_BRIDGE_PASSWORD_CHANGE_FAILED";
    /// 本连接没有等着改密的登录，宿主持有的会话也没有改密标志。
    /// 处理：回登录页。
    #[cfg_attr(feature = "me", allow(dead_code))] // 同上
    pub const NO_PASSWORD_CHANGE_PENDING: &str = "TUI_BRIDGE_NO_PASSWORD_CHANGE_PENDING";
    /// 没有登记这道密钥题：已经答过、超时、属于别的连接、手机那边在答，或这一轮已经结束。
    /// 处理：收起卡片。
    pub const SECRET_QUESTION_NOT_FOUND: &str = "TUI_BRIDGE_SECRET_QUESTION_NOT_FOUND";
    /// 动作和卡片种类对不上；变量名多了、少了或不认识；值为空或超长；用户名或密码为空。`params.field` 指出是哪一项（只有名字，不带值）。
    /// 处理：标出那一项，让用户改了再交。
    pub const SECRET_FIELDS_INVALID: &str = "TUI_BRIDGE_SECRET_FIELDS_INVALID";
    /// 卡片登记之后换过账号：只能拒绝。
    /// 处理：提示后自动改成拒绝（`action: decline`）。
    pub const SECRET_SCOPE_CHANGED: &str = "TUI_BRIDGE_SECRET_SCOPE_CHANGED";
    /// 想用 `turn.answer` 给已登记的密钥题回成功标记，或带了 `free_text`（只对 ≥1.5.0 的客户端）。
    /// 处理：客户端缺陷，改用 `question.secret_submit`。
    pub const SECRET_ANSWER_REJECTED: &str = "TUI_BRIDGE_SECRET_ANSWER_REJECTED";
}

/// `hello.host.capabilities` 的字面值，逐字照抄 tui `protocol/host_info.rs`，以后只增不改。
pub(super) mod capabilities {
    pub const AUTH_CHANGE_PASSWORD: &str = "auth.change_password";
    pub const QUESTION_SECRET_INPUT: &str = "question.secret_input";
    pub const FORGE_TOKEN: &str = "forge.token";
    pub const THREADS_MESSAGES_BEFORE: &str = "threads.messages.before";
    pub const UI_LOCALE_SET: &str = "ui_locale.set";
    /// 只有 Linux 纯终端宿主列（Q-323 甲）。
    pub const AUTH_KEYRING_UNLOCK: &str = "auth.keyring_unlock";
}

/// 桥自己的文案键（`tui.json` 的 `bridge` 组）。
pub(super) mod keys {
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const PASSWORD_CHANGE_REQUIRED: &str = "tui:bridge.password.changeRequired";
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const PASSWORD_OLD_WRONG: &str = "tui:bridge.password.oldWrong";
    /// 缺的那一栏只放在 `params.field`，文案不带占位符。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const PASSWORD_FIELDS_REQUIRED: &str = "tui:bridge.password.fieldsRequired";
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const PASSWORD_STILL_REQUIRED: &str = "tui:bridge.password.stillRequired";
    /// `{{detail}}`：服务端业务码。
    #[cfg_attr(feature = "me", allow(dead_code))] // 改密专用，StablEdge Me 不编
    pub const PASSWORD_FAILED: &str = "tui:bridge.password.failed";
    #[cfg_attr(feature = "me", allow(dead_code))] // 同上
    pub const PASSWORD_NETWORK: &str = "tui:bridge.password.network";
    #[cfg_attr(feature = "me", allow(dead_code))] // 同上
    pub const PASSWORD_NO_PENDING: &str = "tui:bridge.password.noPending";
    pub const SECRET_NOT_FOUND: &str = "tui:bridge.secret.notFound";
    /// `{{field}}`。
    pub const SECRET_FIELDS_INVALID: &str = "tui:bridge.secret.fieldsInvalid";
    pub const SECRET_SCOPE_CHANGED: &str = "tui:bridge.secret.scopeChanged";
    pub const SECRET_ANSWER_REJECTED: &str = "tui:bridge.secret.answerRejected";
    /// `{{code}}`：下游错误码。
    pub const SECRET_STORE_FAILED: &str = "tui:bridge.secret.storeFailed";
    /// `{{code}}`：下游 `FORGE_*` 错误码（`forge.token.url` / `forge.account.add`）。
    pub const FORGE_FAILED: &str = "tui:bridge.forgeToken.failed";
    pub const BAD_CURSOR: &str = "tui:bridge.badCursor";
    /// 图形版宿主收到 `ui_locale.set`（`TUI_BRIDGE_UNSUPPORTED`）。
    pub const LOCALE_SET_UNSUPPORTED: &str = "tui:bridge.localeSetUnsupported";
    /// `auth.keyring_unlock`：密码不对（`LOGIN_FAILED`）。
    #[cfg(target_os = "linux")]
    pub const KEYRING_UNLOCK_WRONG: &str = "tui:bridge.keyringUnlock.wrong";
    /// `auth.keyring_unlock`：没解开（服务没起来、不应答、正在解；`LOGIN_FAILED`）。
    #[cfg(target_os = "linux")]
    pub const KEYRING_UNLOCK_FAILED: &str = "tui:bridge.keyringUnlock.failed";
    /// `auth.keyring_unlock`：只能在桌面上解、此刻不用解或已登录（`UNSUPPORTED`）。
    pub const KEYRING_UNLOCK_UNSUPPORTED: &str = "tui:bridge.keyringUnlock.unsupported";
}

#[cfg(test)]
#[path = "protocol_account_tests.rs"]
mod tests;
