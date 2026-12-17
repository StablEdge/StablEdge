//! 运行期开关：每次调用现读注册表，用户改一个值立即生效，不用重启资源管理器。

use crate::constants::{SETTINGS_KEY, SWITCH_OFF};
use crate::wide::to_wide;
use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
use windows_core::PCWSTR;

/// `HKCU\Software\StablEdge\ThemeShell\<value>` 是非 0 的 DWORD 时返回 true；键不存在、类型不对都算没关。
pub fn is_disabled(value: &str) -> bool {
    let key = to_wide(SETTINGS_KEY);
    let name = to_wide(value);
    let mut data: u32 = SWITCH_OFF;
    let mut size = u32::try_from(std::mem::size_of::<u32>()).unwrap_or_default();
    // SAFETY: 两个字符串以 NUL 结尾并活到调用结束；`data` / `size` 是本地变量，`size` 等于 `data` 的字节数，
    // RRF_RT_REG_DWORD 保证系统最多写 4 字节。
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            PCWSTR(key.as_ptr()),
            PCWSTR(name.as_ptr()),
            RRF_RT_REG_DWORD,
            None,
            Some((&mut data as *mut u32).cast()),
            Some(&mut size as *mut u32),
        )
    };
    status == ERROR_SUCCESS && data != SWITCH_OFF
}
