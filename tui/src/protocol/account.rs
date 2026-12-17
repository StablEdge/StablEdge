//! 账号与密钥入口（plan-c-t1b）的线上常量，与宿主 `src-tauri/src/tui_bridge/protocol_account.rs` 对齐；
//! 改名两边一起改。宿主在 `hello.host.capabilities` 列出对应能力（见 [`super::host_info`]）才调。
//!
//! 改密、身份类别、内容合规这几组只有团队版用；StablEdge Me 照留常量，不报未用。
#![cfg_attr(feature = "me", allow(dead_code))]

/// 方法名。
pub mod methods {
    /// 改密码：`{old_password, new_password}` → `{password_changed, revoked_other_sessions, next, status?, needs_company?}`。
    pub const AUTH_CHANGE_PASSWORD: &str = "auth.change_password";
    /// 提交一道已登记的密钥类题：`{question_id, sub_id, action, values?, group?, username?, password?}`
    /// → `{marker, submitted, accepted}`；`check_group` 只回组容量 `{members_after, max, fits}`。
    pub const QUESTION_SECRET_SUBMIT: &str = "question.secret_submit";
    /// 个人令牌创建页：`{platform, host?, allow_insecure_http?}` → `{url, host, device_flow}`。
    pub const FORGE_TOKEN_URL: &str = "forge.token.url";
    /// 用个人令牌连代码托管账号：`{platform, host, token, allow_insecure_http?}` → 账号信息（不含令牌）。
    pub const FORGE_ACCOUNT_ADD: &str = "forge.account.add";
    /// 改界面语言：`{locale}` → `{ui_locale}`，随后推 `ui_locale_changed`。
    pub const UI_LOCALE_SET: &str = "ui_locale.set";
    /// 员工确认看过内容合规检测说明（Q-314 §8，能力 `notifications.content_audit`）：无参数 → 更新后的
    /// `auth.status`，随后推一次 `auth_changed`。
    pub const AUTH_CONTENT_AUDIT_ACK: &str = "auth.content_audit.ack";
    /// 在终端里解开系统钥匙串（Q-323 甲，只有 Linux 纯终端宿主）：`{password}` → `{unlocked: true}`；
    /// 只在 `auth.credential_store.keyring_unlock` 为 `terminal` 时调（见 `crate::credential_store`）。
    pub const AUTH_KEYRING_UNLOCK: &str = "auth.keyring_unlock";
}

/// 错误码（`docs/error-codes.md` §73）。
pub mod codes {
    pub const PASSWORD_OLD_WRONG: &str = "TUI_BRIDGE_PASSWORD_OLD_WRONG";
    /// `params.field` 是缺的那一栏（`old_password` / `new_password`）。
    pub const PASSWORD_FIELDS_REQUIRED: &str = "TUI_BRIDGE_PASSWORD_FIELDS_REQUIRED";
    pub const PASSWORD_STILL_REQUIRED: &str = "TUI_BRIDGE_PASSWORD_STILL_REQUIRED";
    pub const NO_PASSWORD_CHANGE_PENDING: &str = "TUI_BRIDGE_NO_PASSWORD_CHANGE_PENDING";
    pub const SECRET_QUESTION_NOT_FOUND: &str = "TUI_BRIDGE_SECRET_QUESTION_NOT_FOUND";
    /// `params.field` 是出错的那一项（只有名字）。
    pub const SECRET_FIELDS_INVALID: &str = "TUI_BRIDGE_SECRET_FIELDS_INVALID";
    pub const SECRET_SCOPE_CHANGED: &str = "TUI_BRIDGE_SECRET_SCOPE_CHANGED";
    /// 下游照搬：主机要走 http，得本人再确认一次才带 `allow_insecure_http: true` 重发。
    pub const FORGE_INSECURE_HOST: &str = "FORGE_INSECURE_HOST";
}

/// 请求和应答里的字段名、取值。
pub mod fields {
    pub const OLD_PASSWORD: &str = "old_password";
    pub const NEW_PASSWORD: &str = "new_password";
    /// 错误 `params` 里指出哪一栏 / 哪一项。
    pub const FIELD: &str = "field";
    /// `auth.change_password` 应答的 `next`。
    pub const NEXT_SIGNED_IN: &str = "signed_in";
    pub const NEXT_NEEDS_COMPANY: &str = "needs_company";
    pub const NEXT_RELOGIN: &str = "relogin";
    /// `auth.login` 应答里要先改密码的分支。
    pub const NEEDS_PASSWORD_CHANGE: &str = "needs_password_change";
    /// `auth.status` / `hello.auth` 里宿主会话的改密标志。
    pub const MUST_CHANGE_PASSWORD: &str = "must_change_password";
    /// `auth.status`、`auth.login` 成功应答、`auth_changed` 里的身份类别（Q-305）：
    /// `personal` / `enterprise`；缺这个字段（旧宿主）按企业算。个人时 `company_*` 是空串。
    pub const PRINCIPAL_KIND: &str = "principal_kind";
    pub const PRINCIPAL_PERSONAL: &str = "personal";
    /// 同上三处的显示名（Q-315）：「真名 > 企业昵称 > 用户名」，登录后不是空串；老宿主不带时显示 `username`。
    /// 只用来显示，换没换人仍比 `username`。
    pub const DISPLAY_NAME: &str = "display_name";
    /// 同上三处的内容合规检测告知（Q-314 §8）：企业开了才有
    /// `{enabled, notice_mode, notice_text, notice_pending}`，个人身份或没开时没有这一项。
    pub const CONTENT_AUDIT: &str = "content_audit";
    pub const ENABLED: &str = "enabled";
    /// `once`；其余取值（`persistent` 和认不得的）都按常驻。
    pub const NOTICE_MODE: &str = "notice_mode";
    pub const NOTICE_MODE_ONCE: &str = "once";
    /// 企业自定义告知（只显示不翻译）；空串用本地默认文案。
    pub const NOTICE_TEXT: &str = "notice_text";
    pub const NOTICE_PENDING: &str = "notice_pending";
    /// `ui_locale.set` 跟随系统。
    pub const LOCALE_SYSTEM: &str = "system";
}

/// `question.secret_submit` 的 `action`。
pub mod actions {
    pub const SAVE: &str = "save";
    pub const DELETE: &str = "delete";
    pub const ALLOW: &str = "allow";
    pub const DECLINE: &str = "decline";
    /// 只做组容量预检，不了结。
    pub const CHECK_GROUP: &str = "check_group";
}
