//! browser 工具 `login` 动作的结果状态：宿主 `/secure/browser_tool/login` 响应的 `status`
//! 取值，sidecar 据此决定给模型的下一步提示（问凭据 / 选账号）。
//!
//! 真源在这里，经 `codegen_ipc` 生成 Python 的 `BROWSER_LOGIN_STATUS_*`，两端不再各写一份。

/// 保管箱里没有该站点（或指定用户名）的 agent 账号：agent 应走
/// `ask_user(input_kind="credential")`。
pub const NEEDS_CREDENTIALS: &str = "needs_credentials";
/// 该站点有多个 agent 账号且没指定 `username`：响应带 `candidates`（只有用户名），
/// agent 选一个再调 `login`，拿不准就问用户。不填表。
pub const NEEDS_ACCOUNT_CHOICE: &str = "needs_account_choice";
/// 已填表未提交（`submit=false`）。
pub const FILLED: &str = "filled";
/// 已填表并提交。
pub const SUBMITTED: &str = "submitted";

pub const ALL: &[(&str, &str)] = &[
    ("NEEDS_CREDENTIALS", NEEDS_CREDENTIALS),
    ("NEEDS_ACCOUNT_CHOICE", NEEDS_ACCOUNT_CHOICE),
    ("FILLED", FILLED),
    ("SUBMITTED", SUBMITTED),
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_are_snake_case_and_unique() {
        let mut seen = std::collections::HashSet::new();
        for &(name, value) in ALL {
            assert!(
                value.chars().all(|c| c.is_ascii_lowercase() || c == '_'),
                "{name} must be snake_case, got {value}"
            );
            assert_eq!(
                name.to_ascii_lowercase(),
                value,
                "{name} must mirror its value"
            );
            assert!(seen.insert(value), "duplicate value {value}");
        }
    }
}
