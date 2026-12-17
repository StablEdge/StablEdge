//! Windows：当前登录会话能不能用凭据管理器。
//!
//! 凭据管理器按登录会话存取：通过 OpenSSH 密钥登录（S4U，`LsaLogonUser` 的 Network 类型）、
//! WinRM 这类网络登录进来的会话没有凭据集，读写一律报 `ERROR_NO_SUCH_LOGON_SESSION`（1312）。
//! 微软 CredRead / CredWrite 文档：「登录会话不存在或没有关联的凭据集；网络登录会话没有凭据集」。
//! 这个错误由会话决定、与目标名无关，所以**只读**一个不存在的目标就能分辨：正常会话回
//! `ERROR_NOT_FOUND`，没有凭据集的会话回 1312。不写探针条目——交互式登录下除了这一次读，
//! 凭据管理器里什么都不变。
//!
//! 只在宿主启动、决定凭据存在哪时调一次；进程中途不换存放处，免得两边各存一半。
//! 用密码登录的 SSH（`LOGON32_LOGON_NETWORK_CLEARTEXT`）会话带凭据，预期探到可用、不走退路；
//! 判定看的是实际返回码，不看是不是 SSH。使用方：`backend::choose`。

use std::ffi::c_void;
use std::iter::once;

use windows_sys::Win32::Foundation::{GetLastError, ERROR_NOT_FOUND, ERROR_NO_SUCH_LOGON_SESSION};
use windows_sys::Win32::Security::Credentials::{
    CredFree, CredReadW, CREDENTIALW, CRED_TYPE_GENERIC,
};

/// 探测目标名 = keyring 服务名 + 这个后缀。keyring 自己的目标名是 `<条目名>.<服务名>`，
/// 不会和它重名；万一真有人存了这个名字，也只是读成功、照常用凭据管理器。
pub(crate) const PROBE_TARGET_SUFFIX: &str = "/credential-store-probe";
/// `CredReadW` 的 flags 是保留位，必须为 0。
const READ_FLAGS: u32 = 0;

/// 改存文件时写进日志的原因。
pub(crate) const NO_CREDENTIAL_SET_REASON: &str =
    "this logon session has no credential set (ERROR_NO_SUCH_LOGON_SESSION), \
     e.g. an SSH key logon or another network logon";

/// 探测结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LogonCredentials {
    /// 凭据管理器可用：读到 `ERROR_NOT_FOUND`，或者读成功。
    Available,
    /// 本登录会话没有凭据集（1312），凭据管理器在本进程里读写都会失败。
    NoCredentialSet,
    /// 别的错误。不当作「没有凭据集」，照旧用凭据管理器；带上错误码给日志。
    Unknown(u32),
}

/// 按 `CredReadW` 失败时的错误码分类；`None` 表示读成功。
pub(crate) fn classify(read_error: Option<u32>) -> LogonCredentials {
    match read_error {
        None | Some(ERROR_NOT_FOUND) => LogonCredentials::Available,
        Some(ERROR_NO_SUCH_LOGON_SESSION) => LogonCredentials::NoCredentialSet,
        Some(code) => LogonCredentials::Unknown(code),
    }
}

/// 探测用的目标名（UTF-16，以 NUL 结尾）。
pub(crate) fn probe_target(service: &str) -> Vec<u16> {
    format!("{service}{PROBE_TARGET_SUFFIX}")
        .encode_utf16()
        .chain(once(0))
        .collect()
}

/// 读一次凭据管理器，看本登录会话有没有凭据集。只读，不写、不删。
pub(crate) fn probe(service: &str) -> LogonCredentials {
    let target = probe_target(service);
    let mut found: *mut CREDENTIALW = std::ptr::null_mut();
    // SAFETY: `target` 以 NUL 结尾，调用期间一直活着；`found` 是本地变量的有效出参指针。
    let ok = unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, READ_FLAGS, &mut found) };
    if ok != 0 {
        // SAFETY: 读成功时 `found` 由 CredReadW 分配，这里不读内容、只释放这一次。
        unsafe { CredFree(found.cast::<c_void>().cast_const()) };
        return classify(None);
    }
    // SAFETY: 无参数；紧跟在失败的调用之后取本线程的错误码。
    classify(Some(unsafe { GetLastError() }))
}
