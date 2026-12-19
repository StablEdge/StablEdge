//! 文件后端上（Linux 无窗口宿主钥匙串不能用、Windows 无凭据集会话），登录时会话没能存进凭据文件
//! （目录不可写、磁盘满、属主或权限 / ACL 不对）怎么办。两平台原因码相同，只有归类按各自的错误码。
//!
//! 系统钥匙串 / 凭据管理器上存不下照旧拒绝登录（`credential_session_install` 的规则）。存文件时
//! 不拒：会话落盘口 `credentials::KeyringSessionSink::persist` 把写不进当作成功，登录和令牌续期都
//! 照常换上新会话（只在宿主内存里），宿主一退出就得重新登录。续期也放行是因为服务端已经轮转了
//! 刷新令牌，退回旧会话反而用不了。原因码记在这里，`auth.status` / 登录应答的
//! `credential_store` 据此带 `session_saved: false` 和 `save_error`，终端版客户端明说「没存下」。
//! 之后任何一次落盘成功、退出登录、换账号（`persist` 成功 / `clear`）时清掉。
//! 原因码只有下面几个固定值，不带路径以外的任何细节，更不带凭据。

use std::sync::Mutex;

/// 凭据文件或目录的属主、权限 / ACL 不对，或者是符号链接、联接（`CREDENTIAL_FILE_INSECURE`）。
#[cfg(any(target_os = "linux", windows))]
pub(crate) const INSECURE: &str = "insecure";
/// 磁盘满了（Linux ENOSPC；Windows `ERROR_HANDLE_DISK_FULL` / `ERROR_DISK_FULL`）。
#[cfg(any(target_os = "linux", windows))]
pub(crate) const NO_SPACE: &str = "no_space";
/// 目录不可写、只读（Linux EACCES / EPERM / EROFS；Windows `ERROR_ACCESS_DENIED` / `ERROR_WRITE_PROTECT`）。
#[cfg(any(target_os = "linux", windows))]
pub(crate) const NOT_WRITABLE: &str = "not_writable";
/// 其余写入失败（含超时）。
#[cfg(any(target_os = "linux", windows))]
pub(crate) const WRITE_FAILED: &str = "write_failed";

static REASON: Mutex<Option<&'static str>> = Mutex::new(None);

fn set(reason: Option<&'static str>) {
    *REASON
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = reason;
}

/// 最近一次登录的会话没存下的原因；存下了、或者已经退出登录就是 `None`。
pub(crate) fn reason() -> Option<&'static str> {
    *REASON
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 会话存下了，或者会话没了（退出登录、换账号）。
pub(crate) fn forget() {
    set(None);
}

/// 会话装上了却没落盘：存文件时记下原因并返回 `true`（放行，本次会话留在内存里）；
/// 用系统钥匙串 / 凭据管理器时返回 `false`（调用方照旧拒绝这次登录）。`detail` 只用来归类，不进日志。
#[cfg(any(target_os = "linux", windows))]
pub(crate) fn keep(detail: &str) -> bool {
    if !super::uses_files() {
        return false;
    }
    let reason = classify(detail);
    tracing::warn!(
        reason,
        "会话没能存进凭据文件，本次登录只在宿主内存里有效，宿主退出后需要重新登录"
    );
    set(Some(reason));
    true
}

#[cfg(not(any(target_os = "linux", windows)))]
pub(crate) fn keep(_detail: &str) -> bool {
    false
}

/// 按错误文字归类（文字来自 `keyring::Error` 与 `std::io::Error` 的 Display）。
#[cfg(target_os = "linux")]
pub(crate) fn classify(detail: &str) -> &'static str {
    const ENOSPC: &str = "os error 28";
    const NOT_WRITABLE_ERRORS: [&str; 3] = ["os error 13", "os error 1)", "os error 30"];
    if detail.contains(super::file_perms::INSECURE_CODE) {
        INSECURE
    } else if detail.contains(ENOSPC) {
        NO_SPACE
    } else if NOT_WRITABLE_ERRORS.iter().any(|code| detail.contains(code)) {
        NOT_WRITABLE
    } else {
        WRITE_FAILED
    }
}

/// 按错误文字归类（文字来自 `keyring::Error` 与 `std::io::Error` 的 Display，系统错误以
/// `(os error N)` 结尾；带括号匹配，免得 5 误中 50）。
#[cfg(windows)]
pub(crate) fn classify(detail: &str) -> &'static str {
    /// `ERROR_HANDLE_DISK_FULL`(39)、`ERROR_DISK_FULL`(112)。
    const NO_SPACE_ERRORS: [&str; 2] = ["(os error 39)", "(os error 112)"];
    /// `ERROR_ACCESS_DENIED`(5)、`ERROR_WRITE_PROTECT`(19)。
    const NOT_WRITABLE_ERRORS: [&str; 2] = ["(os error 5)", "(os error 19)"];
    if detail.contains(super::file_perms::INSECURE_CODE) {
        INSECURE
    } else if NO_SPACE_ERRORS.iter().any(|code| detail.contains(code)) {
        NO_SPACE
    } else if NOT_WRITABLE_ERRORS.iter().any(|code| detail.contains(code)) {
        NOT_WRITABLE
    } else {
        WRITE_FAILED
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn save_errors_are_classified_by_windows_codes() {
        let cases = [
            (
                "Couldn't access platform secure storage: CREDENTIAL_FILE_INSECURE: C:\\x is not a plain directory or regular file",
                INSECURE,
            ),
            ("Platform secure storage failure: 磁盘空间不足。 (os error 112)", NO_SPACE),
            ("Platform secure storage failure: disk is full (os error 39)", NO_SPACE),
            ("Couldn't access platform secure storage: 拒绝访问。 (os error 5)", NOT_WRITABLE),
            ("Platform secure storage failure: write protected (os error 19)", NOT_WRITABLE),
            ("Platform secure storage failure: (os error 50)", WRITE_FAILED),
            ("keyring call timed out", WRITE_FAILED),
        ];
        for (detail, expected) in cases {
            assert_eq!(classify(detail), expected, "{detail}");
        }
    }

    #[test]
    fn system_credential_manager_still_rejects_unsaved_sessions() {
        forget();
        assert!(!keep("磁盘空间不足。 (os error 112)"));
        assert_eq!(reason(), None);
    }
}
