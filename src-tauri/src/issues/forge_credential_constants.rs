//! GitHub 共用取凭据（[`super::forge_credential`]）的文案：拿不到凭据的两种原因与发送身份的显示。
//!
//! 导航名与设置页一致（settings-045 后：「连接与账号 › 代码托管账号」）。
//! 回写失败原因与回写文案同口径，不随界面语言变化。

/// 代码托管里没有 github.com 的账号。
pub const CRED_NONE: &str =
    "还没有可用的 GitHub 凭据：请在「设置 › 连接与账号 › 代码托管账号」连接 github.com 的账号";
/// 代码托管里有 github.com 账号但令牌缺失。
pub const CRED_FORGE_TOKEN_MISSING: &str =
    "代码托管账号里 github.com 账号的令牌缺失，请到「设置 › 连接与账号 › 代码托管账号」重新连接";

/// 发送身份（回写详情「以谁的身份发」）：`代码托管账号 <login>`；login 未知时只显示这几个字。
pub const IDENTITY_FORGE: &str = "代码托管账号";
pub const IDENTITY_LOGIN_SEPARATOR: &str = " ";
/// 日志与 `Debug` 里令牌位置的占位。
pub const TOKEN_REDACTED: &str = "<redacted>";
