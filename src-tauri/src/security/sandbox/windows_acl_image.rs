//! 整份 DACL 的原样读出 / 写回，以及按原始字节辨认 ACE（仅 Windows），供 `windows_acl_detach` 用。
//!
//! [`read_image`] / [`write_aces`] 按原始字节整份读写，不经 `SetEntriesInAclW`，ACE 次序原样保留；
//! 整树写回时恢复继承并铺整棵子树（断开 `Detached` 只给用例模拟用户自己断开的目录）；
//! 快路径（`DetachedLocal` / `Exact`）只改 P 这一层（`SetFileSecurityW`）。
//! 调用方负责持 `windows_acl::with_path_acl_lock`。

use super::windows_acl_edit::{
    read_dacl, wide, write_dacl_local, ACCESS_ALLOWED_ACE_TYPE, APPEND_AT_END,
};
use std::path::Path;
use windows::core::PCWSTR;
use windows::Win32::Security::Authorization::{SetNamedSecurityInfoW, SE_FILE_OBJECT};
#[cfg(test)]
use windows::Win32::Security::PROTECTED_DACL_SECURITY_INFORMATION;
use windows::Win32::Security::{
    AddAce, GetAce, GetSecurityDescriptorControl, InitializeAcl, ACE_HEADER, ACE_REVISION, ACL,
    DACL_SECURITY_INFORMATION, INHERITED_ACE, OBJECT_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR,
    SE_DACL_PROTECTED, UNPROTECTED_DACL_SECURITY_INFORMATION,
};

/// ACE 头里标志字节的偏移（类型、标志、大小）。
pub(super) const ACE_FLAGS_OFFSET: usize = 1;
/// 允许 / 拒绝型 ACE 里 SID 的起始偏移（4 字节头 + 4 字节掩码）。
const ACE_SID_OFFSET: usize = 8;
/// SID 里颁发机构的偏移与长度（修订号、子授权个数之后 6 字节）。
const SID_AUTHORITY_OFFSET: usize = 2;
const SID_AUTHORITY_LEN: usize = 6;
/// `SECURITY_APP_PACKAGE_AUTHORITY`（S-1-15-…）。
const APP_PACKAGE_AUTHORITY: [u8; SID_AUTHORITY_LEN] = [0, 0, 0, 0, 0, 15];

/// 一份 DACL 的原样拷贝：控制位、ACL 修订号、按次序的每条 ACE 原始字节。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct DaclImage {
    pub control: u16,
    pub revision: u8,
    pub aces: Vec<Vec<u8>>,
}

/// 整份写回时对继承的处理。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Inheritance {
    /// 断开继承（置 SE_DACL_PROTECTED），子树按新 DACL 重新继承。只给用例模拟「用户自己断开的目录」；
    /// 生产断开 P 走快路径 `DetachedLocal`（不重算子树，见模块文档）。
    #[cfg(test)]
    Detached,
    /// 恢复继承：父目录的可继承 ACE 重新流进来，并铺到整棵子树。
    Inherited,
    /// 快路径断开：只改这一层（置保护位，`control` 是原控制位），子项不动。
    DetachedLocal { control: u16 },
    /// 快路径恢复：按原控制位把记下的原 DACL 原样写回这一层，子项不动、不重新继承。
    Exact { control: u16 },
}

/// 整份写回 DACL 的函数；恢复路径经它写盘，测试可换成失败桩。
pub(super) type AceWriter = fn(&Path, u8, &[Vec<u8>], Inheritance) -> Result<(), String>;

pub(super) fn is_protected(image: &DaclImage) -> bool {
    image.control & SE_DACL_PROTECTED.0 != 0
}

pub(super) fn is_inherited(ace: &[u8]) -> bool {
    ace.get(ACE_FLAGS_OFFSET)
        .is_some_and(|flags| u32::from(*flags) & INHERITED_ACE.0 != 0)
}

/// 允许型、SID 颁发机构为 15 的 ACE：可写根授给 AppContainer / 能力 SID 的允许。
pub(super) fn is_app_package_allow(ace: &[u8]) -> bool {
    ace.first() == Some(&ACCESS_ALLOWED_ACE_TYPE) && has_app_package_sid(ace)
}

/// SID 颁发机构为 15（不论允许还是拒绝）。
pub(super) fn has_app_package_sid(ace: &[u8]) -> bool {
    let start = ACE_SID_OFFSET + SID_AUTHORITY_OFFSET;
    ace.get(start..start + SID_AUTHORITY_LEN) == Some(APP_PACKAGE_AUTHORITY.as_slice())
}

/// 父目录 DACL 的指纹：去掉颁发机构 15 的 ACE 后，控制位里的保护位 + 修订号 + 逐条 ACE 的 SHA-256。
/// 断开期间只多了沙箱自己的 AppContainer ACE 时指纹不变，快路径恢复才安全；变了就整树恢复。
pub(super) fn fingerprint(image: &DaclImage) -> String {
    use sha2::{Digest, Sha256};
    let mut digest = Sha256::new();
    digest.update((image.control & SE_DACL_PROTECTED.0).to_le_bytes());
    digest.update([image.revision]);
    for ace in image.aces.iter().filter(|ace| !has_app_package_sid(ace)) {
        digest.update(u32::try_from(ace.len()).unwrap_or(u32::MAX).to_le_bytes());
        digest.update(ace);
    }
    digest
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// 断开后的整份 ACE（显式原样 + 复制件）与复制件本身。
pub(super) fn detached_aces(image: &DaclImage) -> (Vec<Vec<u8>>, Vec<Vec<u8>>) {
    let inherited_bit = u8::try_from(INHERITED_ACE.0).unwrap_or(u8::MAX);
    let mut aces = Vec::with_capacity(image.aces.len());
    let mut copies = Vec::new();
    for ace in &image.aces {
        if !is_inherited(ace) {
            aces.push(ace.clone());
        } else if !is_app_package_allow(ace) {
            let mut copy = ace.clone();
            copy[ACE_FLAGS_OFFSET] &= !inherited_bit;
            copies.push(copy.clone());
            aces.push(copy);
        }
    }
    (aces, copies)
}

/// 从 `aces` 里认领复制件（从末尾往前、逐字节相等），返回剩下的；缺任何一条返回 `None`。
pub(super) fn without_copies(aces: &[Vec<u8>], copies: &[Vec<u8>]) -> Option<Vec<Vec<u8>>> {
    let mut remaining = aces.to_vec();
    for copy in copies.iter().rev() {
        let position = remaining.iter().rposition(|ace| ace == copy)?;
        remaining.remove(position);
    }
    Some(remaining)
}

/// 原样读出 `path` 的 DACL：控制位、修订号和每条 ACE 的字节（含继承来的）。
pub(super) fn read_image(path: &Path) -> Result<DaclImage, String> {
    let path_w = wide(path.as_os_str());
    let (descriptor, dacl) = read_dacl(&path_w)?;
    let (mut control, mut revision) = (0_u16, 0_u32);
    unsafe {
        GetSecurityDescriptorControl(
            PSECURITY_DESCRIPTOR(descriptor.0),
            &mut control,
            &mut revision,
        )
    }
    .map_err(|error| format!("GetSecurityDescriptorControl: {error}"))?;
    let (count, acl_revision) = unsafe { ((*dacl).AceCount, (*dacl).AclRevision) };
    let mut aces = Vec::with_capacity(usize::from(count));
    for index in 0..count {
        let mut ace: *mut core::ffi::c_void = std::ptr::null_mut();
        unsafe { GetAce(dacl, u32::from(index), &mut ace) }
            .map_err(|error| format!("GetAce: {error}"))?;
        let size = usize::from(unsafe { (*(ace as *const ACE_HEADER)).AceSize });
        let bytes = unsafe { std::slice::from_raw_parts(ace as *const u8, size) };
        aces.push(bytes.to_vec());
    }
    Ok(DaclImage {
        control,
        revision: acl_revision,
        aces,
    })
}

/// 用 `aces`（原始字节，按此次序）重建 DACL 写回 `path`，并按 `inheritance` 断开或恢复继承；
/// 走 `SetNamedSecurityInfoW`，子树随之重新继承。
pub(super) fn write_aces(
    path: &Path,
    revision: u8,
    aces: &[Vec<u8>],
    inheritance: Inheritance,
) -> Result<(), String> {
    let path_w = wide(path.as_os_str());
    let mut buffer = build_acl(revision, aces)?;
    let rebuilt = buffer.as_mut_ptr().cast::<ACL>();
    let protection = match inheritance {
        #[cfg(test)]
        Inheritance::Detached => PROTECTED_DACL_SECURITY_INFORMATION.0,
        Inheritance::Inherited => UNPROTECTED_DACL_SECURITY_INFORMATION.0,
        Inheritance::DetachedLocal { control } => {
            return write_dacl_local(&path_w, control | SE_DACL_PROTECTED.0, rebuilt);
        }
        Inheritance::Exact { control } => return write_dacl_local(&path_w, control, rebuilt),
    };
    let status = unsafe {
        SetNamedSecurityInfoW(
            PCWSTR(path_w.as_ptr()),
            SE_FILE_OBJECT,
            OBJECT_SECURITY_INFORMATION(DACL_SECURITY_INFORMATION.0 | protection),
            None,
            None,
            Some(rebuilt.cast_const()),
            None,
        )
    };
    match status.0 {
        0 => Ok(()),
        code => Err(format!("SetNamedSecurityInfoW: {code}")),
    }
}

/// 只改本对象地写回 `aces`（持久授权遍历用）：保留 `control` 里的保护位与自动继承位。
pub(super) fn write_local(
    path: &Path,
    control: u16,
    revision: u8,
    aces: &[Vec<u8>],
) -> Result<(), String> {
    let mut buffer = build_acl(revision, aces)?;
    write_dacl_local(
        &wide(path.as_os_str()),
        control,
        buffer.as_mut_ptr().cast::<ACL>(),
    )
}

/// 按原始字节依次拼出一份 ACL（按 DWORD 对齐的缓冲区，调用方持有到写完）。
fn build_acl(revision: u8, aces: &[Vec<u8>]) -> Result<Vec<u32>, String> {
    let header_size = std::mem::size_of::<ACL>();
    let acl_size = header_size + aces.iter().map(Vec::len).sum::<usize>();
    let acl_size = u32::try_from(acl_size).map_err(|_| "ACL too large".to_owned())?;
    let mut buffer = vec![0_u32; (acl_size as usize).div_ceil(std::mem::size_of::<u32>())];
    let rebuilt = buffer.as_mut_ptr().cast::<ACL>();
    let revision = ACE_REVISION(u32::from(revision));
    unsafe {
        InitializeAcl(rebuilt, acl_size, revision)
            .map_err(|error| format!("InitializeAcl: {error}"))?;
        for ace in aces {
            let size = u32::try_from(ace.len()).map_err(|_| "ACE too large".to_owned())?;
            let start = ace.as_ptr().cast::<core::ffi::c_void>();
            AddAce(rebuilt, revision, APPEND_AT_END, start, size)
                .map_err(|error| format!("AddAce: {error}"))?;
        }
    }
    Ok(buffer)
}
