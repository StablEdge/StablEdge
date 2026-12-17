//! 终端版的 AppUserModelID：`<应用标识>.terminal`。
//!
//! 没登记过的 AUMID 系统不显示 toast。纯终端包不建开始菜单快捷方式，所以在 HKCU
//! `Software\Classes\AppUserModelId\<AUMID>` 下写 `DisplayName`（按界面语言的「StablEdge 终端版」）
//! 与 `IconUri`（随包图标释放到 local_data 下）：先读、相同就不写。注册表写不进去时退到开始菜单
//! 快捷方式（[`super::shortcut`]）；两样都失败记 `NOTIFY_AUMID_UNREGISTERED`，通知只走终端桥。
//!
//! 卸载（NSIS `StablEdgeRemoveTerminalNotifyAumid`）与 `stabledge-host --unregister` 删同一个键和快捷方式。

use std::io;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS, WIN32_ERROR};
use windows_sys::Win32::System::Registry::{
    RegDeleteKeyW, RegDeleteTreeW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ,
    RRF_RT_REG_SZ,
};

use crate::host::constants::APP_IDENTIFIER;
use crate::notify::LOG_TARGET;

/// 两种登记都失败：系统不会显示终端版的 toast。只进日志（error-codes §75）。
pub(crate) const NOTIFY_AUMID_UNREGISTERED: &str = "NOTIFY_AUMID_UNREGISTERED";

/// 接在应用标识后面，和图形版的 AUMID（应用标识本身）分开。
const AUMID_SUFFIX: &str = ".terminal";
const AUMID_KEY_PARENT: &str = r"Software\Classes\AppUserModelId";
const VALUE_DISPLAY_NAME: &str = "DisplayName";
const VALUE_ICON_URI: &str = "IconUri";
/// 释放到 local_data 下的图标文件名。
const ICON_FILE_NAME: &str = "terminal-notify-icon.png";
const ICON_PNG: &[u8] = include_bytes!("../../../icons/128x128.png");
const U16_BYTES: usize = std::mem::size_of::<u16>();

/// 登记结果只算一次（进程内界面语言变了也不重写，下次启动再对齐）。
static REGISTERED: OnceLock<bool> = OnceLock::new();

/// 终端版的 AUMID。
pub(super) fn app_id() -> String {
    format!("{APP_IDENTIFIER}{AUMID_SUFFIX}")
}

fn key_path(app_id: &str) -> String {
    format!(r"{AUMID_KEY_PARENT}\{app_id}")
}

/// 确保已登记；登记上了返回 AUMID。
pub(super) fn ensure() -> Option<String> {
    let registered = *REGISTERED.get_or_init(register);
    registered.then(app_id)
}

fn register() -> bool {
    let app_id = app_id();
    let display_name = crate::notify::text::app_title();
    let icon = release_icon();
    match write_registry(&app_id, &display_name, icon.as_deref()) {
        Ok(changed) => {
            tracing::info!(target: LOG_TARGET, changed, "terminal AUMID registered");
            true
        }
        Err(registry_error) => match super::shortcut::ensure(&app_id, &display_name) {
            Ok(()) => {
                tracing::warn!(target: LOG_TARGET, %registry_error, "AUMID registry write failed; using a start menu shortcut");
                true
            }
            Err(shortcut_error) => {
                tracing::warn!(
                    target: LOG_TARGET,
                    code = NOTIFY_AUMID_UNREGISTERED,
                    %registry_error,
                    %shortcut_error,
                    "terminal AUMID is not registered; toasts are skipped"
                );
                false
            }
        },
    }
}

/// 把随包图标写到 local_data 下（内容相同就不写）；拿不到目录或写失败返回 `None`（不带图标照样登记）。
fn release_icon() -> Option<PathBuf> {
    let dir = crate::host::context()
        .ok()?
        .paths()
        .identifier_dirs()
        .local_data?;
    let path = dir.join(ICON_FILE_NAME);
    if std::fs::read(&path).is_ok_and(|bytes| bytes == ICON_PNG) {
        return Some(path);
    }
    let written = std::fs::create_dir_all(&dir).and_then(|()| std::fs::write(&path, ICON_PNG));
    match written {
        Ok(()) => Some(path),
        Err(error) => {
            tracing::warn!(target: LOG_TARGET, %error, "release notify icon failed");
            None
        }
    }
}

/// 写 `DisplayName` / `IconUri`，已是这个值的不写；返回有没有改动。
fn write_registry(app_id: &str, display_name: &str, icon: Option<&Path>) -> io::Result<bool> {
    let key = key_path(app_id);
    let mut changed = write_if_changed(&key, VALUE_DISPLAY_NAME, display_name)?;
    if let Some(icon) = icon {
        changed |= write_if_changed(&key, VALUE_ICON_URI, &icon.to_string_lossy())?;
    }
    Ok(changed)
}

fn write_if_changed(key: &str, name: &str, value: &str) -> io::Result<bool> {
    if read_string(key, name)?.as_deref() == Some(value) {
        return Ok(false);
    }
    write_string(key, name, value)?;
    Ok(true)
}

/// 删键与快捷方式；本来就没有也算成功。
pub(super) fn unregister() -> Result<(), String> {
    let key = key_path(&app_id());
    let registry = delete_key(&key).map_err(|error| format!("registry: {error}"));
    let shortcut = super::shortcut::remove().map_err(|error| format!("shortcut: {error}"));
    registry.and(shortcut)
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

/// 读一个字符串值；键或值不存在返回 `None`。
fn read_string(key: &str, name: &str) -> io::Result<Option<String>> {
    let key_w = wide(key);
    let name_w = wide(name);
    let mut size: u32 = 0;
    // SAFETY: 两个字符串都以 NUL 结尾且在调用期间存活；pvdata 为空时只回填所需字节数。
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key_w.as_ptr(),
            name_w.as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut size,
        )
    };
    if status == ERROR_FILE_NOT_FOUND {
        return Ok(None);
    }
    check(status)?;
    let mut buf = vec![0u16; (size as usize).div_ceil(U16_BYTES)];
    // SAFETY: buf 至少 size 字节，RegGetValueW 不会越界写入。
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key_w.as_ptr(),
            name_w.as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            buf.as_mut_ptr().cast(),
            &mut size,
        )
    };
    if status == ERROR_FILE_NOT_FOUND {
        return Ok(None);
    }
    check(status)?;
    let units: Vec<u16> = buf.into_iter().take_while(|unit| *unit != 0).collect();
    Ok(Some(String::from_utf16_lossy(&units)))
}

/// 写一个字符串值；键不存在时 `RegSetKeyValueW` 自己建。
fn write_string(key: &str, name: &str, value: &str) -> io::Result<()> {
    let key_w = wide(key);
    let name_w = wide(name);
    let data_w = wide(value);
    let byte_len = u32::try_from(data_w.len() * U16_BYTES)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "registry value too long"))?;
    // SAFETY: data_w 含结尾 NUL，byte_len 恰为其字节数；字符串在调用期间存活。
    let status = unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            key_w.as_ptr(),
            name_w.as_ptr(),
            REG_SZ,
            data_w.as_ptr().cast(),
            byte_len,
        )
    };
    check(status)
}

/// 删掉整个键（含值与子键）；不存在算成功。
fn delete_key(key: &str) -> io::Result<()> {
    let key_w = wide(key);
    // SAFETY: 字符串以 NUL 结尾且在调用期间存活。
    let status = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, key_w.as_ptr()) };
    if status != ERROR_FILE_NOT_FOUND {
        check(status)?;
    }
    // SAFETY: 同上；RegDeleteTreeW 清掉内容后键本身可能还在。
    let status = unsafe { RegDeleteKeyW(HKEY_CURRENT_USER, key_w.as_ptr()) };
    if status == ERROR_FILE_NOT_FOUND {
        return Ok(());
    }
    check(status)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminal_aumid_is_the_identifier_plus_suffix() {
        assert_eq!(app_id(), format!("{APP_IDENTIFIER}.terminal"));
        assert_ne!(app_id(), APP_IDENTIFIER);
        assert_eq!(
            key_path(&app_id()),
            format!(r"Software\Classes\AppUserModelId\{APP_IDENTIFIER}.terminal")
        );
    }

    #[test]
    fn bundled_icon_is_a_png() {
        const PNG_MAGIC: [u8; 8] = [0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1a, b'\n'];
        assert!(ICON_PNG.starts_with(&PNG_MAGIC));
    }
}
