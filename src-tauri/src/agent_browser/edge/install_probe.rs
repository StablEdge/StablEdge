//! 读 Edge 安装现场：EdgeUpdate 在注册表里记的版本状态、可执行文件自带的文件版本。
//! 只读，不改注册表也不碰 Edge 进程；读不到一律当「没有」处理，诊断不能让启动更脆。
//!
//! 注册表与版本资源只有 Windows 有；macOS 上两项一律读不到（mac 分支，保护清单 §62）。
#![cfg_attr(not(windows), allow(dead_code))]

use std::path::Path;

/// Edge 稳定版在 EdgeUpdate 里的应用 GUID。
pub const EDGE_STABLE_APP_GUID: &str = "{56EB18F8-B008-4CBD-B6D2-8C97FE7E9062}";
/// 系统级安装：EdgeUpdate 是 32 位程序，64 位宿主要显式走 `WOW6432Node` 才看得到它写的键。
const CLIENTS_KEY_WOW64: &str = r"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients";
/// 原生视图与按用户安装（HKCU）用的路径。
const CLIENTS_KEY: &str = r"SOFTWARE\Microsoft\EdgeUpdate\Clients";
/// 当前（更新落地后将生效的）版本。
pub const VALUE_PV: &str = "pv";
/// 更新挂起期间仍在跑的旧版本；更新落地后 EdgeUpdate 会删掉它。
pub const VALUE_OPV: &str = "opv";
/// 挂起期间 EdgeUpdate 留下的「把 new_msedge.exe 换上去」命令行。
pub const VALUE_CMD: &str = "cmd";

/// EdgeUpdate `Clients\{GUID}` 下与更新挂起有关的三个值；值不存在为 `None`。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct UpdateClientState {
    pub pv: Option<String>,
    pub opv: Option<String>,
    pub cmd: Option<String>,
}

impl UpdateClientState {
    fn is_empty(&self) -> bool {
        self.pv.is_none() && self.opv.is_none() && self.cmd.is_none()
    }
}

/// 非 Windows 没有 EdgeUpdate 注册表（mac 分支）。
#[cfg(not(windows))]
pub fn read_update_client_state() -> UpdateClientState {
    UpdateClientState::default()
}

/// 依次查 HKLM 32 位视图、HKLM 原生视图、HKCU，取第一处有值的。
#[cfg(windows)]
pub fn read_update_client_state() -> UpdateClientState {
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

    [
        (HKEY_LOCAL_MACHINE, CLIENTS_KEY_WOW64),
        (HKEY_LOCAL_MACHINE, CLIENTS_KEY),
        (HKEY_CURRENT_USER, CLIENTS_KEY),
    ]
    .into_iter()
    .map(|(root, base)| {
        let subkey = format!(r"{base}\{EDGE_STABLE_APP_GUID}");
        UpdateClientState {
            pv: win::read_string(root, &subkey, VALUE_PV),
            opv: win::read_string(root, &subkey, VALUE_OPV),
            cmd: win::read_string(root, &subkey, VALUE_CMD),
        }
    })
    .find(|state| !state.is_empty())
    .unwrap_or_default()
}

/// 可执行文件资源里的文件版本（`a.b.c.d`）；没有版本资源或读失败为 `None`。
#[cfg(windows)]
pub fn exe_file_version(exe: &Path) -> Option<String> {
    win::file_version(exe)
}

/// 非 Windows 没有 PE 版本资源（mac 分支）。
#[cfg(not(windows))]
pub fn exe_file_version(_exe: &Path) -> Option<String> {
    None
}

#[cfg(windows)]
mod win {
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW, VS_FIXEDFILEINFO,
    };
    use windows_sys::Win32::System::Registry::{
        RegGetValueW, HKEY, RRF_NOEXPAND, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
    };

    const U16_BYTES: usize = std::mem::size_of::<u16>();
    /// `VerQueryValueW` 取根块（`VS_FIXEDFILEINFO`）用的子块名。
    const VERSION_ROOT_BLOCK: &str = "\\";
    /// `VS_FIXEDFILEINFO.dwSignature` 的固定值。
    const FIXED_FILE_INFO_SIGNATURE: u32 = 0xFEEF_04BD;
    /// 版本号每段占半个 DWORD。
    const WORD_BITS: u32 = 16;
    const LOW_WORD_MASK: u32 = 0xFFFF;
    /// Win32 `BOOL` 的假值。
    const WIN32_FALSE: i32 = 0;

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// 读一个字符串值（REG_SZ / REG_EXPAND_SZ，不展开）；不存在、读失败或为空为 `None`。
    pub(super) fn read_string(root: HKEY, subkey: &str, value: &str) -> Option<String> {
        let (subkey_w, value_w) = (wide(subkey), wide(value));
        let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND;
        let mut size: u32 = 0;
        // SAFETY: 两个字符串都以 NUL 结尾且在调用期间存活；pvdata 为空时只回填所需字节数。
        let status = unsafe {
            RegGetValueW(
                root,
                subkey_w.as_ptr(),
                value_w.as_ptr(),
                flags,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut size,
            )
        };
        if status != ERROR_SUCCESS {
            return None;
        }
        let mut buf = vec![0u16; (size as usize).div_ceil(U16_BYTES)];
        // SAFETY: buf 至少 size 字节，RegGetValueW 不会越界写入。
        let status = unsafe {
            RegGetValueW(
                root,
                subkey_w.as_ptr(),
                value_w.as_ptr(),
                flags,
                std::ptr::null_mut(),
                buf.as_mut_ptr().cast(),
                &mut size,
            )
        };
        if status != ERROR_SUCCESS {
            return None;
        }
        let units: Vec<u16> = buf
            .into_iter()
            .take(size as usize / U16_BYTES)
            .take_while(|unit| *unit != 0)
            .collect();
        let text = String::from_utf16_lossy(&units).trim().to_string();
        (!text.is_empty()).then_some(text)
    }

    pub(super) fn file_version(exe: &Path) -> Option<String> {
        let path: Vec<u16> = exe
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut ignored_handle = 0u32;
        // SAFETY: path 以 NUL 结尾且在调用期间存活。
        let size = unsafe { GetFileVersionInfoSizeW(path.as_ptr(), &mut ignored_handle) };
        if size == 0 {
            return None;
        }
        let mut block = vec![0u8; size as usize];
        // SAFETY: block 恰好 size 字节，API 不会写出界。
        let read =
            unsafe { GetFileVersionInfoW(path.as_ptr(), 0, size, block.as_mut_ptr().cast()) };
        if read == WIN32_FALSE {
            return None;
        }
        let root = wide(VERSION_ROOT_BLOCK);
        let mut info: *mut core::ffi::c_void = std::ptr::null_mut();
        let mut len = 0u32;
        // SAFETY: block 是上一步填好的版本资源，info 指回 block 内部，block 在读完前一直存活。
        let found =
            unsafe { VerQueryValueW(block.as_ptr().cast(), root.as_ptr(), &mut info, &mut len) };
        if found == WIN32_FALSE
            || info.is_null()
            || (len as usize) < std::mem::size_of::<VS_FIXEDFILEINFO>()
        {
            return None;
        }
        // SAFETY: 长度已校验；block 是字节缓冲，不保证对齐，所以按非对齐读。
        let fixed = unsafe { std::ptr::read_unaligned(info as *const VS_FIXEDFILEINFO) };
        if fixed.dwSignature != FIXED_FILE_INFO_SIGNATURE {
            return None;
        }
        Some(format!(
            "{}.{}.{}.{}",
            fixed.dwFileVersionMS >> WORD_BITS,
            fixed.dwFileVersionMS & LOW_WORD_MASK,
            fixed.dwFileVersionLS >> WORD_BITS,
            fixed.dwFileVersionLS & LOW_WORD_MASK
        ))
    }
}
