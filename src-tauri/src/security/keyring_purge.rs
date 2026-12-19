//! 卸载时按 keyring 服务名精确删除本产品的系统凭据（Q-107 甲）。
//!
//! keyring-rs 3.x 的 windows-native 后端把 `Entry::new(service, user)` 存成 Generic 凭据：
//! TargetName = `{user}.{service}`，UserName = `{user}`（keyring-3.6.3 `src/windows.rs`
//! `WinCredential::new_with_target`）。本产品的条目名是动态的（v2 定位键、登录会话、forge、
//! 渠道、插件令牌……），卸载程序列不全，所以由主程序枚举当前用户的凭据，只删**同时**满足：
//!
//! 1. 类型是 Generic；
//! 2. TargetName 完整等于 `UserName + "." + service`（service 整段、大小写敏感比较）。
//!
//! 其他程序的凭据、别的服务名（内部版 `stabedge-internal`、e2e 的 `stabedge-e2e`）都不满足
//! 第 2 条，不会被删。枚举只读条目名与用户名，不读、不记录凭据内容。

/// keyring-rs 拼 TargetName 时 user 与 service 之间的分隔符。
pub const TARGET_SEPARATOR: char = '.';

/// 凭据库里的一条记录（只含判定所需的字段）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CredentialRecord {
    pub target_name: String,
    pub user_name: String,
    /// 是否 Generic 凭据（keyring-rs 只写这一种）。
    pub generic: bool,
}

/// 一次清理的结果。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct PurgeOutcome {
    /// 命中本服务名的条目数。
    pub matched: usize,
    pub deleted: usize,
    pub failed: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PurgeError {
    /// 服务名为空：拒绝执行，避免匹配面扩大。
    EmptyService,
    /// 枚举凭据失败；非 Windows 平台没有凭据库实现，也归这一类。
    List(String),
}

/// 凭据库访问，拆出来便于单测注入假实现。
pub trait CredentialBackend {
    fn list(&self) -> Result<Vec<CredentialRecord>, PurgeError>;
    /// 按 TargetName 删除一条 Generic 凭据；条目已不存在视为成功。
    fn delete_generic(&self, target_name: &str) -> Result<(), String>;
}

/// 这条凭据是不是 keyring-rs 以 `service` 写入的。
pub fn is_service_credential(record: &CredentialRecord, service: &str) -> bool {
    if !record.generic || service.is_empty() {
        return false;
    }
    record
        .target_name
        .strip_prefix(record.user_name.as_str())
        .and_then(|rest| rest.strip_prefix(TARGET_SEPARATOR))
        .is_some_and(|tail| tail == service)
}

/// 删除 `service` 名下的全部条目；单条失败不中断，计入 `failed`。
pub fn purge_service(
    backend: &dyn CredentialBackend,
    service: &str,
) -> Result<PurgeOutcome, PurgeError> {
    if service.is_empty() {
        return Err(PurgeError::EmptyService);
    }
    let mut outcome = PurgeOutcome::default();
    for record in backend.list()? {
        if !is_service_credential(&record, service) {
            continue;
        }
        outcome.matched += 1;
        match backend.delete_generic(&record.target_name) {
            Ok(()) => outcome.deleted += 1,
            Err(_) => outcome.failed += 1,
        }
    }
    Ok(outcome)
}

/// 当前平台的系统凭据库。
pub struct SystemCredentials;

/// 其余平台的失败说明：只有 Windows 卸载程序会调用 `--purge-credentials`；
/// macOS 的钥匙串实现在 `keyring_purge_macos.rs`（§93）。
#[cfg(not(any(windows, target_os = "macos")))]
const UNSUPPORTED_PLATFORM: &str = "credential purge is only implemented on Windows";

#[cfg(not(any(windows, target_os = "macos")))]
impl CredentialBackend for SystemCredentials {
    fn list(&self) -> Result<Vec<CredentialRecord>, PurgeError> {
        Err(PurgeError::List(String::from(UNSUPPORTED_PLATFORM)))
    }

    fn delete_generic(&self, _target_name: &str) -> Result<(), String> {
        Err(String::from(UNSUPPORTED_PLATFORM))
    }
}

#[cfg(windows)]
mod windows_store {
    use super::{CredentialBackend, CredentialRecord, PurgeError, SystemCredentials};
    use windows_sys::Win32::Foundation::ERROR_NOT_FOUND;
    use windows_sys::Win32::Security::Credentials::{
        CredDeleteW, CredEnumerateW, CredFree, CREDENTIALW, CRED_TYPE_GENERIC,
    };

    /// 不带过滤、不带 CRED_ENUMERATE_ALL_CREDENTIALS：返回当前用户全部凭据，TargetName 原样。
    const ENUMERATE_FLAGS: u32 = 0;
    const DELETE_FLAGS: u32 = 0;

    fn not_found(error: &std::io::Error) -> bool {
        error.raw_os_error() == i32::try_from(ERROR_NOT_FOUND).ok()
    }

    /// SAFETY 前提：`text` 为空指针或指向以 NUL 结尾的 UTF-16 串。
    unsafe fn wide_to_string(text: *const u16) -> String {
        if text.is_null() {
            return String::new();
        }
        let mut len = 0usize;
        // SAFETY: 调用方保证以 NUL 结尾，逐个读到 NUL 为止。
        while unsafe { *text.add(len) } != 0 {
            len += 1;
        }
        // SAFETY: 前 `len` 个 u16 都在同一块已分配内存内。
        String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(text, len) })
    }

    impl CredentialBackend for SystemCredentials {
        fn list(&self) -> Result<Vec<CredentialRecord>, PurgeError> {
            let mut count: u32 = 0;
            let mut items: *mut *mut CREDENTIALW = std::ptr::null_mut();
            let filter = std::ptr::null();
            // SAFETY: 过滤串传空指针；count / items 是本地变量的有效指针。
            let ok = unsafe { CredEnumerateW(filter, ENUMERATE_FLAGS, &mut count, &mut items) };
            if ok == 0 {
                let error = std::io::Error::last_os_error();
                return if not_found(&error) {
                    Ok(Vec::new())
                } else {
                    Err(PurgeError::List(error.to_string()))
                };
            }
            let mut records = Vec::with_capacity(count as usize);
            for index in 0..count as usize {
                // SAFETY: CredEnumerateW 成功时 items 指向 count 个有效的 CREDENTIALW 指针，
                // 在 CredFree 之前一直有效；字符串字段为空指针或 NUL 结尾。
                let credential = unsafe { &**items.add(index) };
                records.push(CredentialRecord {
                    target_name: unsafe { wide_to_string(credential.TargetName) },
                    user_name: unsafe { wide_to_string(credential.UserName) },
                    generic: credential.Type == CRED_TYPE_GENERIC,
                });
            }
            // SAFETY: items 由 CredEnumerateW 分配，只释放这一次。
            unsafe { CredFree(items as *const core::ffi::c_void) };
            Ok(records)
        }

        fn delete_generic(&self, target_name: &str) -> Result<(), String> {
            let wide: Vec<u16> = target_name.encode_utf16().chain(Some(0)).collect();
            // SAFETY: wide 以 NUL 结尾，调用期间存活。
            let ok = unsafe { CredDeleteW(wide.as_ptr(), CRED_TYPE_GENERIC, DELETE_FLAGS) };
            if ok != 0 {
                return Ok(());
            }
            let error = std::io::Error::last_os_error();
            if not_found(&error) {
                Ok(())
            } else {
                Err(error.to_string())
            }
        }
    }
}

// macOS：按本形态服务名清钥匙串通用密码（§93）。
#[cfg(target_os = "macos")]
#[path = "keyring_purge_macos.rs"]
mod macos_store;

#[cfg(test)]
#[path = "keyring_purge_tests.rs"]
mod tests;
