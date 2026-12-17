//! 登录会话一组宿主事件，从 `constants.rs` 拆出；由 `events` 模块重导出，
//! 引用路径仍是 `crate::ipc::constants::events::*`。codegen 枚举源是本模块的 [`ALL`]，
//! 由 `codegen_ipc::host_events` 并入 `HOST_EVENT`（`events::ALL` 里不再重复登记）。

/// 宿主得知登录会话已被服务端判死（如他处改密），前端应按「会话失效」退出登录。
/// 详见 `docs/events.md` §2.52。
///
/// payload: `AuthSessionInvalidatedPayload { reason }`（`credentials::invalidated_event`）；
/// 全窗口广播，不含 token / 会话 / 账号标识。
pub const AUTH_SESSION_INVALIDATED: &str = "auth_session_invalidated";

/// 宿主持有的「需要改密」标志变为 true（UB 首次登录强制改密，Q-91）。前端应进入不可绕过的
/// 改密页；这**不是**会话失效，不得登出或清会话。详见 `docs/events.md` §2.55。
///
/// payload: `AuthPasswordChangePayload { source }`（`credentials::password_change_event`）；
/// 全窗口广播，不含 token / 会话 / 账号标识。
pub const AUTH_PASSWORD_CHANGE_REQUIRED: &str = "auth_password_change_required";

/// 宿主持有的「需要改密」标志变回 false（以 UB `op=refresh` 响应为准）。前端退出改密页、
/// 恢复正常流程。payload 与 [`AUTH_PASSWORD_CHANGE_REQUIRED`] 相同。详见 `docs/events.md` §2.55。
pub const AUTH_PASSWORD_CHANGE_CLEARED: &str = "auth_password_change_cleared";

/// codegen 枚举源，并入 `events::ALL` 之后输出（见 `codegen_ipc::host_events`）。规则同 `events::ALL`。
/// `events` 里的同名 `ALL` 是显式项，会遮住 glob 重导出的这一个，两者互不干扰。
pub const ALL: &[(&str, &str)] = &[
    ("AUTH_SESSION_INVALIDATED", AUTH_SESSION_INVALIDATED),
    (
        "AUTH_PASSWORD_CHANGE_REQUIRED",
        AUTH_PASSWORD_CHANGE_REQUIRED,
    ),
    ("AUTH_PASSWORD_CHANGE_CLEARED", AUTH_PASSWORD_CHANGE_CLEARED),
];

#[cfg(test)]
mod tests {
    #[test]
    fn names_are_snake_case_and_do_not_clash_with_events() {
        for &(name, value) in super::ALL {
            assert!(
                value.chars().all(|c| c.is_ascii_lowercase() || c == '_'),
                "{name}: {value}"
            );
            assert!(super::super::events::ALL
                .iter()
                .all(|&(n, v)| n != name && v != value));
        }
    }
}
