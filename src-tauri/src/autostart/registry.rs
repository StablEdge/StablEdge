//! Windows：HKCU 注册表实现的 [`AutostartStore`]。
//!
//! 只写 `HKEY_CURRENT_USER`，不需要管理员权限；键不存在时 `RegSetKeyValueW`
//! 会自动创建。

use std::io;

use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS, WIN32_ERROR};
use windows_sys::Win32::System::Registry::{
    RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ, RRF_NOEXPAND,
    RRF_RT_REG_BINARY, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
};

use super::constants::{RUN_KEY, STARTUP_APPROVED_KEY};
use super::logic::AutostartStore;

const U16_BYTES: usize = std::mem::size_of::<u16>();

/// HKCU 下 `Run` / `StartupApproved\Run` 里某个值名的那一项：图形版是 `RUN_VALUE_NAME`，纯终端宿主是
/// `super::core::terminal_host_run_value_name()`（见 [`super::core::Side::value_name`]）。
pub struct RegistryStore {
    value_name: String,
}

impl RegistryStore {
    pub fn new(value_name: String) -> Self {
        Self { value_name }
    }
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn check(status: WIN32_ERROR) -> io::Result<()> {
    if status == ERROR_SUCCESS {
        return Ok(());
    }
    Err(io::Error::from_raw_os_error(status as i32))
}

/// 读取任意类型值的原始字节；值不存在返回 `None`。
fn read_bytes(subkey: &str, value_name: &str, flags: u32) -> io::Result<Option<Vec<u8>>> {
    let subkey_w = wide(subkey);
    let name_w = wide(value_name);
    let mut size: u32 = 0;
    // SAFETY: 两个字符串都以 NUL 结尾且在调用期间存活；pvdata 为空时只回填所需字节数。
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey_w.as_ptr(),
            name_w.as_ptr(),
            flags,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut size,
        )
    };
    if status == ERROR_FILE_NOT_FOUND {
        return Ok(None);
    }
    check(status)?;
    let mut buf = vec![0u8; size as usize];
    // SAFETY: buf 长度等于 size，RegGetValueW 不会越界写入。
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey_w.as_ptr(),
            name_w.as_ptr(),
            flags,
            std::ptr::null_mut(),
            buf.as_mut_ptr().cast(),
            &mut size,
        )
    };
    if status == ERROR_FILE_NOT_FOUND {
        return Ok(None);
    }
    check(status)?;
    buf.truncate(size as usize);
    Ok(Some(buf))
}

fn delete_value(subkey: &str, value_name: &str) -> io::Result<()> {
    let subkey_w = wide(subkey);
    let name_w = wide(value_name);
    // SAFETY: 两个字符串都以 NUL 结尾且在调用期间存活。
    let status =
        unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, subkey_w.as_ptr(), name_w.as_ptr()) };
    if status == ERROR_FILE_NOT_FOUND {
        return Ok(());
    }
    check(status)
}

impl AutostartStore for RegistryStore {
    fn read_run(&self) -> io::Result<Option<String>> {
        let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND;
        let Some(bytes) = read_bytes(RUN_KEY, &self.value_name, flags)? else {
            return Ok(None);
        };
        let units: Vec<u16> = bytes
            .chunks_exact(U16_BYTES)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .take_while(|unit| *unit != 0)
            .collect();
        Ok(Some(String::from_utf16_lossy(&units)))
    }

    fn write_run(&self, data: &str) -> io::Result<()> {
        let subkey_w = wide(RUN_KEY);
        let name_w = wide(&self.value_name);
        let data_w = wide(data);
        let byte_len = u32::try_from(data_w.len() * U16_BYTES)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "autostart value too long"))?;
        // SAFETY: data_w 含结尾 NUL，byte_len 恰为其字节数；字符串在调用期间存活。
        let status = unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                subkey_w.as_ptr(),
                name_w.as_ptr(),
                REG_SZ,
                data_w.as_ptr().cast(),
                byte_len,
            )
        };
        check(status)
    }

    fn delete_run(&self) -> io::Result<()> {
        delete_value(RUN_KEY, &self.value_name)
    }

    fn read_approved(&self) -> io::Result<Option<Vec<u8>>> {
        read_bytes(STARTUP_APPROVED_KEY, &self.value_name, RRF_RT_REG_BINARY)
    }

    fn delete_approved(&self) -> io::Result<()> {
        delete_value(STARTUP_APPROVED_KEY, &self.value_name)
    }
}
