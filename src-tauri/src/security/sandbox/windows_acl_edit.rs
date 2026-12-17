//! 按 SID 增删 DACL 里单条 ACE 的底层读改写（仅 Windows），供 `windows_acl_deny` 用；
//! 整份 DACL 的原样读写在 `windows_acl_image`，与这里共用 [`read_dacl`]。
//!
//! 调用方负责持 `windows_acl::with_path_acl_lock`。`propagate` 为真走 `SetNamedSecurityInfoW`
//! （把可继承 ACE 铺到 / 撤出整棵子树）；为假走 `SetFileSecurityW`，只改这一个对象，不遍历
//! 子树——本机实测 `SetNamedSecurityInfoW` 即便只改不可继承的 ACE 也会走遍整棵子树。
//!
//! 与 `windows_acl::revoke_path_access` 的区别：`REVOKE_ACCESS` 只删允许型 ACE、不删拒绝型
//! （本机核实，与 `ACCESS_MODE` 文档一致）；[`strip_entries`] 按谓词逐条删，两种都能删。

use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{LocalFree, HLOCAL};
use windows::Win32::Security::Authorization::{
    ConvertStringSidToSidW, GetNamedSecurityInfoW, SetEntriesInAclW, SetNamedSecurityInfoW,
    ACCESS_MODE, EXPLICIT_ACCESS_W, SE_FILE_OBJECT, TRUSTEE_IS_SID, TRUSTEE_IS_UNKNOWN, TRUSTEE_W,
};
use windows::Win32::Security::{
    AddAce, EqualSid, GetAce, GetLengthSid, GetSecurityDescriptorControl, InitializeAcl,
    InitializeSecurityDescriptor, SetFileSecurityW, SetSecurityDescriptorControl,
    SetSecurityDescriptorDacl, ACCESS_ALLOWED_ACE, ACE_FLAGS, ACE_HEADER, ACE_REVISION, ACL,
    DACL_SECURITY_INFORMATION, INHERITED_ACE, PSECURITY_DESCRIPTOR, PSID, SECURITY_DESCRIPTOR,
    SECURITY_DESCRIPTOR_CONTROL, SE_DACL_AUTO_INHERITED, SE_DACL_AUTO_INHERIT_REQ,
    SE_DACL_PROTECTED,
};

/// winnt.h `ACCESS_ALLOWED_ACE_TYPE`（`windows` crate 只在未启用的 SystemServices feature 里导出）。
pub(super) const ACCESS_ALLOWED_ACE_TYPE: u8 = 0;
/// winnt.h `ACCESS_DENIED_ACE_TYPE`。
pub(super) const ACCESS_DENIED_ACE_TYPE: u8 = 1;
/// winnt.h `SECURITY_DESCRIPTOR_REVISION`。
const SECURITY_DESCRIPTOR_REVISION: u32 = 1;
/// 只改本对象时要原样保留的 DACL 控制位。
const KEPT_CONTROL: u16 = SE_DACL_AUTO_INHERITED.0 | SE_DACL_PROTECTED.0;
/// 置上 AUTO_INHERIT_REQ，`SetFileSecurityW` 才会保留 SE_DACL_AUTO_INHERITED（本机核实）。
const CONTROL_OF_INTEREST: u16 = KEPT_CONTROL | SE_DACL_AUTO_INHERIT_REQ.0;
/// `AddAce` 的起始下标取最大值 = 追加到末尾。
pub(super) const APPEND_AT_END: u32 = u32::MAX;

/// LocalAlloc 出来的内存，drop 时 LocalFree。
pub(super) struct LocalMem(pub(super) *mut core::ffi::c_void);

impl Drop for LocalMem {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let _ = LocalFree(Some(HLOCAL(self.0)));
            }
        }
    }
}

pub(super) fn wide(text: &std::ffi::OsStr) -> Vec<u16> {
    text.encode_wide().chain(std::iter::once(0)).collect()
}

fn sid_from_text(sid: &str) -> Result<LocalMem, String> {
    let sid_w = wide(std::ffi::OsStr::new(sid));
    let mut psid = PSID::default();
    unsafe { ConvertStringSidToSidW(PCWSTR(sid_w.as_ptr()), &mut psid) }
        .map_err(|error| format!("ConvertStringSidToSidW: {error}"))?;
    Ok(LocalMem(psid.0))
}

/// SDDL 形式的 SID 转成二进制（与 ACE 里的 SID 字节逐字节可比）。
pub(super) fn sid_bytes(sid: &str) -> Result<Vec<u8>, String> {
    let psid = sid_from_text(sid)?;
    let length = unsafe { GetLengthSid(PSID(psid.0)) };
    let length = usize::try_from(length).map_err(|_| "SID too long".to_owned())?;
    Ok(unsafe { std::slice::from_raw_parts(psid.0 as *const u8, length) }.to_vec())
}

/// 读出 DACL；返回的 `LocalMem` 持有整个安全描述符，DACL 指针在它存活期间有效。
pub(super) fn read_dacl(path_w: &[u16]) -> Result<(LocalMem, *mut ACL), String> {
    let mut dacl: *mut ACL = std::ptr::null_mut();
    let mut descriptor = PSECURITY_DESCRIPTOR::default();
    let status = unsafe {
        GetNamedSecurityInfoW(
            PCWSTR(path_w.as_ptr()),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            None,
            None,
            Some(&mut dacl),
            None,
            &mut descriptor,
        )
    };
    if status.0 != 0 {
        return Err(format!("GetNamedSecurityInfoW: {}", status.0));
    }
    let owner = LocalMem(descriptor.0);
    if dacl.is_null() {
        // 空 DACL = 人人全权；在它上面合并拒绝 ACE 会凭空收紧别人的权限，宁可不跑。
        return Err("object has a NULL DACL".to_owned());
    }
    Ok((owner, dacl))
}

/// 写回 DACL：`propagate` 走 SetNamedSecurityInfoW（铺子树），否则 SetFileSecurityW（只改本对象）。
fn write_dacl(
    path_w: &[u16],
    descriptor: &LocalMem,
    dacl: *const ACL,
    propagate: bool,
) -> Result<(), String> {
    if propagate {
        let status = unsafe {
            SetNamedSecurityInfoW(
                PCWSTR(path_w.as_ptr()),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                None,
                None,
                Some(dacl),
                None,
            )
        };
        return match status.0 {
            0 => Ok(()),
            code => Err(format!("SetNamedSecurityInfoW: {code}")),
        };
    }
    let (mut control, mut revision) = (0_u16, 0_u32);
    unsafe {
        GetSecurityDescriptorControl(
            PSECURITY_DESCRIPTOR(descriptor.0),
            &mut control,
            &mut revision,
        )
    }
    .map_err(|error| format!("security descriptor: {error}"))?;
    write_dacl_local(path_w, control, dacl)
}

/// 只改本对象（`SetFileSecurityW`，不遍历子树）：按 `control` 保留保护位与自动继承位。
/// 置上 AUTO_INHERIT_REQ 写入的 DACL 原样落盘，系统不会把父目录的可继承 ACE 再并进来（本机核实）。
pub(super) fn write_dacl_local(
    path_w: &[u16],
    control: u16,
    dacl: *const ACL,
) -> Result<(), String> {
    let mut absolute = SECURITY_DESCRIPTOR::default();
    let target = PSECURITY_DESCRIPTOR(std::ptr::addr_of_mut!(absolute).cast());
    let inherit_req = SE_DACL_AUTO_INHERIT_REQ.0;
    unsafe {
        InitializeSecurityDescriptor(target, SECURITY_DESCRIPTOR_REVISION)
            .and_then(|()| SetSecurityDescriptorDacl(target, true, Some(dacl), false))
            .and_then(|()| {
                SetSecurityDescriptorControl(
                    target,
                    SECURITY_DESCRIPTOR_CONTROL(CONTROL_OF_INTEREST),
                    SECURITY_DESCRIPTOR_CONTROL(inherit_req | (control & KEPT_CONTROL)),
                )
            })
            .map_err(|error| format!("security descriptor: {error}"))?;
        let written = SetFileSecurityW(PCWSTR(path_w.as_ptr()), DACL_SECURITY_INFORMATION, target);
        if !written.as_bool() {
            return Err(format!(
                "SetFileSecurityW: {}",
                std::io::Error::last_os_error()
            ));
        }
    }
    Ok(())
}

/// 把 `entries`（访问模式、掩码、继承标志）按 `sid` 合并进 `path` 的 DACL。
pub(super) fn add_entries(
    path: &Path,
    sid: &str,
    entries: &[(ACCESS_MODE, u32, ACE_FLAGS)],
    propagate: bool,
) -> Result<(), String> {
    let path_w = wide(path.as_os_str());
    let psid = sid_from_text(sid)?;
    let (descriptor, dacl) = read_dacl(&path_w)?;
    let explicit: Vec<EXPLICIT_ACCESS_W> = entries
        .iter()
        .map(|(mode, mask, flags)| EXPLICIT_ACCESS_W {
            grfAccessPermissions: *mask,
            grfAccessMode: *mode,
            grfInheritance: *flags,
            Trustee: TRUSTEE_W {
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_UNKNOWN,
                ptstrName: PWSTR(psid.0.cast()),
                ..Default::default()
            },
        })
        .collect();
    let mut merged: *mut ACL = std::ptr::null_mut();
    let status = unsafe { SetEntriesInAclW(Some(&explicit), Some(dacl), &mut merged) };
    if status.0 != 0 {
        return Err(format!("SetEntriesInAclW: {}", status.0));
    }
    let _merged = LocalMem(merged.cast());
    write_dacl(&path_w, &descriptor, merged, propagate)
}

/// 删掉 `path` 上属于 `sid`、非继承、且 `remove(类型, 标志)` 为真的允许 / 拒绝 ACE；
/// 一条都不删时不写回（免得白白遍历子树）。
pub(super) fn strip_entries(
    path: &Path,
    sid: &str,
    remove: fn(u8, u8) -> bool,
    propagate: bool,
) -> Result<(), String> {
    let path_w = wide(path.as_os_str());
    let psid = sid_from_text(sid)?;
    let (descriptor, dacl) = read_dacl(&path_w)?;
    let (count, revision) = unsafe { ((*dacl).AceCount, u32::from((*dacl).AclRevision)) };
    let mut kept: Vec<(*const core::ffi::c_void, u32)> = Vec::new();
    for index in 0..count {
        let mut ace: *mut core::ffi::c_void = std::ptr::null_mut();
        unsafe { GetAce(dacl, u32::from(index), &mut ace) }
            .map_err(|error| format!("GetAce: {error}"))?;
        let header = unsafe { *(ace as *const ACE_HEADER) };
        let typed = matches!(
            header.AceType,
            ACCESS_ALLOWED_ACE_TYPE | ACCESS_DENIED_ACE_TYPE
        );
        let explicit = u32::from(header.AceFlags) & INHERITED_ACE.0 == 0;
        let ours = typed && explicit && {
            let start =
                unsafe { std::ptr::addr_of!((*(ace as *const ACCESS_ALLOWED_ACE)).SidStart) };
            unsafe { EqualSid(PSID(start as *mut core::ffi::c_void), PSID(psid.0)) }.is_ok()
        };
        if !(ours && remove(header.AceType, header.AceFlags)) {
            kept.push((ace.cast_const(), u32::from(header.AceSize)));
        }
    }
    if kept.len() == usize::from(count) {
        return Ok(());
    }
    let header_size = std::mem::size_of::<ACL>() as u32;
    let acl_size = header_size + kept.iter().map(|(_, size)| size).sum::<u32>();
    let mut buffer = vec![0_u32; (acl_size as usize).div_ceil(std::mem::size_of::<u32>())];
    let rebuilt = buffer.as_mut_ptr().cast::<ACL>();
    unsafe {
        InitializeAcl(rebuilt, acl_size, ACE_REVISION(revision))
            .map_err(|error| format!("InitializeAcl: {error}"))?;
        for (ace, size) in kept {
            AddAce(rebuilt, ACE_REVISION(revision), APPEND_AT_END, ace, size)
                .map_err(|error| format!("AddAce: {error}"))?;
        }
    }
    write_dacl(&path_w, &descriptor, rebuilt, propagate)
}
