//! 读之前核对：属主与 DACL 必须正好是「只给本用户和 SYSTEM」。不符就拒绝，不自动修。
//!
//! 规则（照 Win32-OpenSSH 对私钥文件的要求）：
//! - 属主是当前用户；
//! - DACL 存在、不是空 DACL（空 DACL 等于人人可访问），并带 `SE_DACL_PROTECTED`（不继承上层）；
//! - 每一条 ACE 都是允许项、不是继承来的，SID 只能是当前用户或 SYSTEM。

use std::ffi::c_void;
use std::fmt;
use std::io;
use std::mem::size_of;
use std::os::windows::io::AsRawHandle;
use std::path::Path;

use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::Security::{
    EqualSid, GetAce, GetFileSecurityW, GetKernelObjectSecurity, GetSecurityDescriptorControl,
    GetSecurityDescriptorDacl, GetSecurityDescriptorOwner, ACCESS_ALLOWED_ACE, ACE_HEADER, ACL,
    DACL_SECURITY_INFORMATION, INHERITED_ACE, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR,
    PSID, SE_DACL_PROTECTED,
};

use super::descriptor::Sid;
use super::wide_path;

/// winnt.h `ACCESS_ALLOWED_ACE_TYPE`（windows-sys 放在没开的 SystemServices 里）。
const ACCESS_ALLOWED_ACE_TYPE: u8 = 0;
/// 只取属主和 DACL，不碰 SACL（读 SACL 要额外特权）。
const REQUESTED_INFORMATION: u32 = OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION;
/// 安全描述符缓冲初始大小；不够时按系统给的长度重来一次。
const DESCRIPTOR_INITIAL_BYTES: usize = 512;

/// 哪条规则不满足。只描述权限，不涉及文件内容。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Violation {
    /// 属主不是当前用户。
    ForeignOwner,
    /// 没有 DACL，或者是空 DACL（人人可访问）。
    MissingDacl,
    /// DACL 没断开继承。
    InheritsFromParent,
    /// 有继承来的 ACE。
    InheritedEntry,
    /// 有允许项以外的 ACE（拒绝项、审计项、带对象类型的项等）。
    UnexpectedEntryType,
    /// 有允许项给了当前用户和 SYSTEM 以外的人。
    ForeignGrantee,
}

impl fmt::Display for Violation {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let text = match self {
            Self::ForeignOwner => "owner is not the current user",
            Self::MissingDacl => "no DACL or a NULL DACL",
            Self::InheritsFromParent => "DACL is not protected from inheritance",
            Self::InheritedEntry => "DACL has an inherited entry",
            Self::UnexpectedEntryType => "DACL has an entry that is not access-allowed",
            Self::ForeignGrantee => "DACL grants access to someone other than the user and SYSTEM",
        };
        f.write_str(text)
    }
}

impl Violation {
    fn into_io(self, what: &str) -> io::Error {
        io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!("refusing to use {what}: {self}; restrict it to the current user and SYSTEM"),
        )
    }
}

/// 核对一个已经打开的文件：从同一个句柄取描述符，核对后再从这个句柄读，避免查完被换掉。
/// 句柄需要 `READ_CONTROL`（`File::open` 的读权限已经包含）。
pub(crate) fn verify_file(file: &std::fs::File) -> io::Result<()> {
    let handle: HANDLE = file.as_raw_handle();
    let descriptor = read_descriptor(|buffer, len, needed| {
        // SAFETY: `handle` 在 `file` 存活期间有效；缓冲与出参由 `read_descriptor` 提供。
        unsafe { GetKernelObjectSecurity(handle, REQUESTED_INFORMATION, buffer, len, needed) }
    })?;
    judge(&descriptor).map_err(|violation| violation.into_io("credential file"))
}

/// 按路径核对一个目录（目录不在这里读内容，只看它本身的权限）。
pub(crate) fn verify_dir(path: &Path) -> io::Result<()> {
    let wide = wide_path(path);
    let descriptor = read_descriptor(|buffer, len, needed| {
        // SAFETY: `wide` 以 NUL 结尾且在闭包调用期间存活；缓冲与出参由 `read_descriptor` 提供。
        unsafe { GetFileSecurityW(wide.as_ptr(), REQUESTED_INFORMATION, buffer, len, needed) }
    })?;
    judge(&descriptor).map_err(|violation| violation.into_io("credential directory"))
}

/// 读出自相对格式的安全描述符。缓冲用 `u64` 存，满足对齐。
fn read_descriptor(
    mut call: impl FnMut(PSECURITY_DESCRIPTOR, u32, *mut u32) -> i32,
) -> io::Result<Vec<u64>> {
    let mut words = vec![0u64; DESCRIPTOR_INITIAL_BYTES / size_of::<u64>()];
    loop {
        let capacity = (words.len() * size_of::<u64>()) as u32;
        let mut needed = 0u32;
        if call(words.as_mut_ptr().cast(), capacity, &mut needed) != 0 {
            return Ok(words);
        }
        if needed <= capacity {
            return Err(io::Error::last_os_error());
        }
        words = vec![0u64; (needed as usize).div_ceil(size_of::<u64>())];
    }
}

/// 按上面的规则判定一份描述符。
fn judge(descriptor: &[u64]) -> Result<(), Violation> {
    let sd: PSECURITY_DESCRIPTOR = descriptor.as_ptr().cast_mut().cast();
    let user = Sid::current_user().map_err(|_| Violation::ForeignOwner)?;
    let system = Sid::local_system().map_err(|_| Violation::ForeignGrantee)?;
    // SAFETY: `sd` 是系统刚写进 `descriptor` 的有效描述符，下面只读它。
    unsafe { judge_descriptor(sd, &user, &system) }
}

/// SAFETY 前提：`sd` 指向一个有效的安全描述符，调用期间不变。
pub(crate) unsafe fn judge_descriptor(
    sd: PSECURITY_DESCRIPTOR,
    user: &Sid,
    system: &Sid,
) -> Result<(), Violation> {
    let mut owner: PSID = std::ptr::null_mut();
    let mut defaulted = 0;
    // SAFETY: 调用方保证 `sd` 有效；出参都是本地变量。
    let ok = unsafe { GetSecurityDescriptorOwner(sd, &mut owner, &mut defaulted) };
    // SAFETY: `owner` 非空时指向描述符里的 SID；`user` 自己持有的 SID 有效。
    if ok == 0 || owner.is_null() || unsafe { EqualSid(owner, user.as_psid()) } == 0 {
        return Err(Violation::ForeignOwner);
    }

    let mut control = 0u16;
    let mut revision = 0u32;
    // SAFETY: 同上。
    if unsafe { GetSecurityDescriptorControl(sd, &mut control, &mut revision) } == 0 {
        return Err(Violation::MissingDacl);
    }
    let mut present = 0;
    let mut dacl: *mut ACL = std::ptr::null_mut();
    // SAFETY: 同上。
    let ok = unsafe { GetSecurityDescriptorDacl(sd, &mut present, &mut dacl, &mut defaulted) };
    if ok == 0 || present == 0 || dacl.is_null() {
        return Err(Violation::MissingDacl);
    }
    if control & SE_DACL_PROTECTED == 0 {
        return Err(Violation::InheritsFromParent);
    }

    // SAFETY: `dacl` 指向描述符里的有效 ACL。
    let count = unsafe { (*dacl).AceCount };
    for index in 0..u32::from(count) {
        let mut ace: *mut c_void = std::ptr::null_mut();
        // SAFETY: `index` 小于 ACE 个数；`ace` 是有效出参。
        if unsafe { GetAce(dacl, index, &mut ace) } == 0 {
            return Err(Violation::UnexpectedEntryType);
        }
        // SAFETY: 每条 ACE 都以 ACE_HEADER 开头。
        let header = unsafe { &*ace.cast::<ACE_HEADER>() };
        if u32::from(header.AceFlags) & INHERITED_ACE != 0 {
            return Err(Violation::InheritedEntry);
        }
        if header.AceType != ACCESS_ALLOWED_ACE_TYPE {
            return Err(Violation::UnexpectedEntryType);
        }
        let allowed = ace.cast::<ACCESS_ALLOWED_ACE>();
        // SAFETY: 允许项的 SID 从 `SidStart` 字段开始，与 ACE 在同一块缓冲里。
        let grantee: PSID = unsafe { std::ptr::addr_of_mut!((*allowed).SidStart) }.cast();
        // SAFETY: `grantee` 指向 ACE 里的有效 SID。
        let known = unsafe {
            EqualSid(grantee, user.as_psid()) != 0 || EqualSid(grantee, system.as_psid()) != 0
        };
        if !known {
            return Err(Violation::ForeignGrantee);
        }
    }
    Ok(())
}
