//! 安全标识（SID）与「只给本用户和 SYSTEM」的安全描述符。
//!
//! 描述符是绝对格式：属主、DACL 都是指针，指向本结构自己持有的堆缓冲；结构活着、缓冲不动，
//! 指针就一直有效。

use std::cell::UnsafeCell;
use std::ffi::c_void;
use std::io;
use std::mem::size_of;

use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
use windows_sys::Win32::Security::{
    AddAccessAllowedAceEx, CreateWellKnownSid, GetLengthSid, GetTokenInformation, InitializeAcl,
    InitializeSecurityDescriptor, SetSecurityDescriptorControl, SetSecurityDescriptorDacl,
    SetSecurityDescriptorOwner, TokenUser, WinLocalSystemSid, ACCESS_ALLOWED_ACE, ACE_FLAGS, ACL,
    ACL_REVISION, PSECURITY_DESCRIPTOR, PSID, SECURITY_DESCRIPTOR, SECURITY_MAX_SID_SIZE,
    SE_DACL_PROTECTED, TOKEN_QUERY, TOKEN_USER, WELL_KNOWN_SID_TYPE,
};
use windows_sys::Win32::Storage::FileSystem::FILE_ALL_ACCESS;
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

/// `InitializeSecurityDescriptor` 唯一接受的版本号（winnt.h `SECURITY_DESCRIPTOR_REVISION`；
/// windows-sys 把它放在没开的 `Win32_System_SystemServices` 里，这里照抄数值）。
const SECURITY_DESCRIPTOR_REVISION: u32 = 1;
/// 允许项授予的权限：完全控制，与 Win32-OpenSSH 对私钥要求的属主权限一致。
const GRANTED_ACCESS: u32 = FILE_ALL_ACCESS;
/// ACL 的总长要按 4 字节对齐（DWORD）。
const ACL_ALIGNMENT: usize = size_of::<u32>();
/// `GetTokenInformation(TokenUser)` 的缓冲初始大小；不够时按系统给的长度重来一次。
const TOKEN_USER_INITIAL_BYTES: usize = 128;

/// 自己持有内存的一个 SID。缓冲用 `u32` 存，保证 4 字节对齐。
pub(crate) struct Sid {
    words: Vec<u32>,
}

impl Sid {
    /// SAFETY 前提：`sid` 指向一个有效的 SID。
    unsafe fn copy_from(sid: PSID) -> Self {
        // SAFETY: 调用方保证 `sid` 有效。
        let len = unsafe { GetLengthSid(sid) } as usize;
        let mut words = vec![0u32; len.div_ceil(size_of::<u32>())];
        // SAFETY: 源有 `len` 个字节；目标缓冲不小于 `len` 字节，两者不重叠。
        unsafe { std::ptr::copy_nonoverlapping(sid.cast::<u8>(), words.as_mut_ptr().cast(), len) };
        Self { words }
    }

    pub(crate) fn as_psid(&self) -> PSID {
        self.words.as_ptr().cast_mut().cast::<c_void>()
    }

    pub(crate) fn byte_len(&self) -> usize {
        // SAFETY: 本结构里存的一定是一个完整的 SID。
        unsafe { GetLengthSid(self.as_psid()) as usize }
    }

    /// 本进程令牌上的用户 SID（不是属主默认值；管理员提升后默认属主是 Administrators）。
    pub(crate) fn current_user() -> io::Result<Self> {
        let mut token: HANDLE = std::ptr::null_mut();
        // SAFETY: 当前进程的伪句柄无需关闭；`token` 是有效出参。
        if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let result = token_user_sid(token);
        // SAFETY: `token` 由 OpenProcessToken 打开，只关这一次。
        unsafe { CloseHandle(token) };
        result
    }

    /// 本机 SYSTEM 账号（`S-1-5-18`）。
    pub(crate) fn local_system() -> io::Result<Self> {
        well_known(WinLocalSystemSid)
    }

    /// 别的知名 SID；单测造「不该出现的人」用。
    #[cfg(test)]
    pub(crate) fn well_known(kind: WELL_KNOWN_SID_TYPE) -> io::Result<Self> {
        well_known(kind)
    }
}

fn token_user_sid(token: HANDLE) -> io::Result<Sid> {
    let mut words = vec![0u64; TOKEN_USER_INITIAL_BYTES / size_of::<u64>()];
    loop {
        let capacity = (words.len() * size_of::<u64>()) as u32;
        let mut needed = 0u32;
        // SAFETY: 缓冲有 `capacity` 字节、8 字节对齐（满足 TOKEN_USER）；`needed` 是有效出参。
        let ok = unsafe {
            GetTokenInformation(
                token,
                TokenUser,
                words.as_mut_ptr().cast(),
                capacity,
                &mut needed,
            )
        };
        if ok != 0 {
            // SAFETY: 成功时缓冲开头是一个 TOKEN_USER，其中 SID 指针指向同一缓冲内。
            let user = unsafe { &*words.as_ptr().cast::<TOKEN_USER>() };
            // SAFETY: 系统给出的 SID 有效，复制出来后不再引用这块缓冲。
            return Ok(unsafe { Sid::copy_from(user.User.Sid) });
        }
        if needed as usize <= words.len() * size_of::<u64>() {
            return Err(io::Error::last_os_error());
        }
        words = vec![0u64; (needed as usize).div_ceil(size_of::<u64>())];
    }
}

fn well_known(kind: WELL_KNOWN_SID_TYPE) -> io::Result<Sid> {
    let mut size = SECURITY_MAX_SID_SIZE;
    let mut words = vec![0u32; (SECURITY_MAX_SID_SIZE as usize).div_ceil(size_of::<u32>())];
    // SAFETY: 缓冲有 SECURITY_MAX_SID_SIZE 字节；本机知名 SID 不需要域 SID。
    let ok = unsafe {
        CreateWellKnownSid(
            kind,
            std::ptr::null_mut(),
            words.as_mut_ptr().cast(),
            &mut size,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(Sid { words })
}

/// 一条允许项：谁、带什么继承标志。
pub(crate) struct Grant<'a> {
    pub(crate) sid: &'a Sid,
    pub(crate) flags: ACE_FLAGS,
}

/// 属主 + 受保护（不继承）的 DACL，只含给定的允许项。
/// 描述符放在 `UnsafeCell` 里：系统 API 经由 `as_ptr` 给出的指针原地改它是合法的。
pub(crate) struct Descriptor {
    descriptor: Box<UnsafeCell<SECURITY_DESCRIPTOR>>,
    _owner: Sid,
    _acl: Vec<u32>,
}

impl Descriptor {
    pub(crate) fn build(owner: &Sid, grants: &[Grant<'_>]) -> io::Result<Self> {
        let owner = Sid {
            words: owner.words.clone(),
        };
        let mut acl = new_acl(grants)?;
        let acl_ptr = acl.as_mut_ptr().cast::<ACL>();
        for grant in grants {
            // SAFETY: ACL 已初始化且按 `new_acl` 算好的长度留足了这些 ACE 的空间。
            let ok = unsafe {
                AddAccessAllowedAceEx(
                    acl_ptr,
                    ACL_REVISION,
                    grant.flags,
                    GRANTED_ACCESS,
                    grant.sid.as_psid(),
                )
            };
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
        }
        // SAFETY: 全零是 SECURITY_DESCRIPTOR 的合法初值，紧接着由系统初始化。
        let descriptor: Box<UnsafeCell<SECURITY_DESCRIPTOR>> =
            Box::new(UnsafeCell::new(unsafe { std::mem::zeroed() }));
        let sd: PSECURITY_DESCRIPTOR = descriptor.get().cast();
        // SAFETY: `sd` 指向本结构持有的描述符；属主和 ACL 缓冲同样由本结构持有，地址不再变。
        let ok = unsafe {
            InitializeSecurityDescriptor(sd, SECURITY_DESCRIPTOR_REVISION) != 0
                && SetSecurityDescriptorOwner(sd, owner.as_psid(), 0) != 0
                && SetSecurityDescriptorDacl(sd, 1, acl_ptr, 0) != 0
                && SetSecurityDescriptorControl(sd, SE_DACL_PROTECTED, SE_DACL_PROTECTED) != 0
        };
        if !ok {
            return Err(io::Error::last_os_error());
        }
        Ok(Self {
            descriptor,
            _owner: owner,
            _acl: acl,
        })
    }

    pub(crate) fn as_ptr(&self) -> PSECURITY_DESCRIPTOR {
        self.descriptor.get().cast()
    }
}

/// 按允许项算出 ACL 长度并初始化一块空 ACL。
fn new_acl(grants: &[Grant<'_>]) -> io::Result<Vec<u32>> {
    // ACCESS_ALLOWED_ACE 末尾的 SidStart 是 SID 的第一个 DWORD，按 SID 实长另算。
    let ace_fixed = size_of::<ACCESS_ALLOWED_ACE>() - size_of::<u32>();
    let aces: usize = grants
        .iter()
        .map(|grant| ace_fixed + grant.sid.byte_len())
        .sum();
    let bytes = (size_of::<ACL>() + aces).next_multiple_of(ACL_ALIGNMENT);
    let mut acl = vec![0u32; bytes / ACL_ALIGNMENT];
    // SAFETY: 缓冲正好 `bytes` 字节、4 字节对齐。
    if unsafe { InitializeAcl(acl.as_mut_ptr().cast(), bytes as u32, ACL_REVISION) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(acl)
}
