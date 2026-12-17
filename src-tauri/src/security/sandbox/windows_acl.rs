//! 沙盒路径 ACL 的授予与撤销（仅 Windows）。
//!
//! `grant_to_package`（rappct）和 [`revoke_path_access`] 都是「读 DACL → 改 → 整份写回」，
//! 同一路径上的两次操作交错时，后写入的会盖掉先写入的 ACE。Q-87 起多次运行共用同一份
//! Skill 快照根，workspace 只读根 / 可写根、运行时目录本来也可能被并发运行共用，所以
//! 每段读改写都放在按规范化路径区分的进程内锁 [`with_path_acl_lock`] 里。插件进程给
//! 运行时目录授权时走同一把锁。
//!
//! 撤销只撤调用方自己的 SID（`REVOKE_ACCESS` 只删该 SID 的 ACE）。0.4.5 起同一工作区的运行共用
//! 一个固定 SID（见 `windows_identity`），并发运行之间按（SID，路径）引用计数，最后一个走时才撤
//! （见 `windows_run_grants`）。

use super::windows_acl_deny::{INSTALL_READ, NEVER_GRANTED, PASSAGE};
use super::SandboxError;
use rappct::acl::{grant_to_package, AccessMask, ResourcePath};
use rappct::sid::AppContainerSid;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use windows::Win32::Storage::FileSystem::{FILE_GENERIC_EXECUTE, FILE_TRAVERSE};

const FILE_READ: u32 = AccessMask::FILE_GENERIC_READ.0;
const FILE_READ_WRITE: u32 = AccessMask::FILE_GENERIC_READ.0 | AccessMask::FILE_GENERIC_WRITE.0;
/// 程序、运行时：读 + 执行。
pub(super) const FILE_READ_EXECUTE: u32 = AccessMask::FILE_GENERIC_READ.0 | FILE_GENERIC_EXECUTE.0;
/// 只读根：读 + 遍历。
pub(super) const DIRECTORY_READ: u32 = FILE_READ | FILE_TRAVERSE.0;
/// 可写根、临时根：读写 + 遍历。
pub(super) const DIRECTORY_READ_WRITE: u32 = FILE_READ_WRITE | FILE_TRAVERSE.0;
/// 沙箱给本次 SID 授的全部掩码（含遮挡里的）；编译期核对都不含 `NEVER_GRANTED`（`DELETE` /
/// `FILE_DELETE_CHILD`），测试再逐个核对。
pub(super) const GRANT_MASKS: [u32; 7] = [
    FILE_READ,
    FILE_READ_WRITE,
    FILE_READ_EXECUTE,
    DIRECTORY_READ,
    DIRECTORY_READ_WRITE,
    PASSAGE,
    INSTALL_READ,
];
const _: () = assert!(grants_nothing_forbidden(&GRANT_MASKS));

const fn grants_nothing_forbidden(masks: &[u32]) -> bool {
    let mut index = 0;
    while index < masks.len() {
        if masks[index] & NEVER_GRANTED != 0 {
            return false;
        }
        index += 1;
    }
    true
}

/// 正被某个线程做 ACL 读改写的路径；释放时唤醒等待者。表里只有在用的路径，不会增长。
static HELD: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);
static RELEASED: Condvar = Condvar::new();

fn held() -> MutexGuard<'static, Option<HashSet<PathBuf>>> {
    HELD.lock().unwrap_or_else(PoisonError::into_inner)
}

/// 锁的键：能规范化就用规范化路径（盘符大小写、`..`、联接点都归一到实际对象），
/// 路径不存在时退回原样（此时 ACL 操作本身也会失败）。
pub(super) fn lock_key(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

/// 一条路径的进程内 ACL 锁；drop 即释放。同一路径上的 DACL「读 → 改 → 写回」必须
/// 整段在持锁期间完成。一个线程同一时刻只持有一把，不会互相等成死锁。
pub(crate) struct PathAclLock {
    key: PathBuf,
}

impl PathAclLock {
    pub(crate) fn acquire(path: &Path) -> Self {
        let key = lock_key(path);
        let mut guard = held();
        while guard.get_or_insert_with(HashSet::new).contains(&key) {
            guard = RELEASED.wait(guard).unwrap_or_else(PoisonError::into_inner);
        }
        guard.get_or_insert_with(HashSet::new).insert(key.clone());
        Self { key }
    }
}

impl Drop for PathAclLock {
    fn drop(&mut self) {
        if let Some(set) = held().as_mut() {
            set.remove(&self.key);
        }
        RELEASED.notify_all();
    }
}

/// 持有 `path` 的 ACL 锁执行 `job`。
pub(crate) fn with_path_acl_lock<T>(path: &Path, job: impl FnOnce() -> T) -> T {
    let _lock = PathAclLock::acquire(path);
    job()
}

/// 不计数的单次授权；运行流程已改走 `windows_run_grants`，这里只留给测试夹具。
#[cfg_attr(not(test), allow(dead_code))]
pub(super) fn grant_directory(
    sid: &AppContainerSid,
    path: &Path,
    mask: u32,
) -> Result<(), SandboxError> {
    with_path_acl_lock(path, || {
        grant_to_package(
            ResourcePath::Directory(path.to_path_buf()),
            sid,
            AccessMask(mask),
        )
    })
    .map_err(|_| SandboxError::Setup)
}

#[cfg_attr(not(test), allow(dead_code))]
pub(super) fn grant_file(
    sid: &AppContainerSid,
    path: &Path,
    mask: u32,
) -> Result<(), SandboxError> {
    with_path_acl_lock(path, || {
        grant_to_package(
            ResourcePath::File(path.to_path_buf()),
            sid,
            AccessMask(mask),
        )
    })
    .map_err(|_| SandboxError::Setup)
}

/// 撤掉 `sid_sddl` 在 `path` 上的全部 ACE（只影响这个 SID，见模块说明）。
#[cfg_attr(not(test), allow(dead_code))]
pub(super) fn revoke_path_access(path: &Path, sid_sddl: &str) -> Result<(), String> {
    with_path_acl_lock(path, || revoke_unlocked(path, sid_sddl))
}

/// 同 [`revoke_path_access`]，调用方已持 `path` 的锁（引用计数在锁内判断是不是最后一个）。
pub(super) fn revoke_unlocked(path: &Path, sid_sddl: &str) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Authorization::{
        ConvertStringSidToSidW, GetNamedSecurityInfoW, SetEntriesInAclW, SetNamedSecurityInfoW,
        EXPLICIT_ACCESS_W, REVOKE_ACCESS, SE_FILE_OBJECT, TRUSTEE_FORM, TRUSTEE_IS_SID,
        TRUSTEE_IS_UNKNOWN, TRUSTEE_TYPE, TRUSTEE_W,
    };
    use windows::Win32::Security::{
        ACE_FLAGS, ACL, DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR,
    };

    let sid_wide = sid_sddl
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect::<Vec<_>>();
    let path_wide = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect::<Vec<_>>();
    let mut sid = windows::Win32::Security::PSID::default();
    let mut descriptor = PSECURITY_DESCRIPTOR::default();
    let mut old_dacl: *mut ACL = std::ptr::null_mut();
    let mut new_dacl: *mut ACL = std::ptr::null_mut();
    unsafe {
        ConvertStringSidToSidW(PCWSTR(sid_wide.as_ptr()), &mut sid)
            .map_err(|error| error.to_string())?;
        let mut trustee = TRUSTEE_W {
            TrusteeForm: TRUSTEE_FORM(TRUSTEE_IS_SID.0),
            TrusteeType: TRUSTEE_TYPE(TRUSTEE_IS_UNKNOWN.0),
            ptstrName: PWSTR(sid.0.cast()),
            ..Default::default()
        };
        let entry = EXPLICIT_ACCESS_W {
            grfAccessMode: REVOKE_ACCESS,
            grfInheritance: ACE_FLAGS(0),
            Trustee: std::mem::take(&mut trustee),
            ..Default::default()
        };
        let status = GetNamedSecurityInfoW(
            PCWSTR(path_wide.as_ptr()),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            None,
            None,
            Some(&mut old_dacl),
            None,
            &mut descriptor,
        );
        if status.0 != 0 {
            let _ = LocalFree(Some(HLOCAL(sid.0)));
            return Err(format!("GetNamedSecurityInfoW: {status:?}"));
        }
        let status = SetEntriesInAclW(Some(&[entry]), Some(old_dacl), &mut new_dacl);
        if status.0 == 0 {
            let applied = SetNamedSecurityInfoW(
                PWSTR(path_wide.as_ptr().cast_mut()),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                None,
                None,
                Some(new_dacl),
                None,
            );
            if applied.0 != 0 {
                let _ = LocalFree(Some(HLOCAL(new_dacl.cast())));
                let _ = LocalFree(Some(HLOCAL(descriptor.0)));
                let _ = LocalFree(Some(HLOCAL(sid.0)));
                return Err(format!("SetNamedSecurityInfoW: {applied:?}"));
            }
        }
        let _ = LocalFree(Some(HLOCAL(new_dacl.cast())));
        let _ = LocalFree(Some(HLOCAL(descriptor.0)));
        let _ = LocalFree(Some(HLOCAL(sid.0)));
        if status.0 != 0 {
            return Err(format!("SetEntriesInAclW: {status:?}"));
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "windows_acl_tests.rs"]
mod tests;
