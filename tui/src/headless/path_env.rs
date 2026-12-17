//! 隐藏子命令 `stabledge __path add|remove <目录>`（对齐稿 v1.1 §1「安装（Windows）」）：图形版安装器
//! 经 nsExec 调它改用户 PATH，不用 NSIS 自己的字符串（上限 1024，PATH 超长会被截断写坏）。
//!
//! - 读写 `HKCU\Environment\Path`，保留原来的值类型（没有这个值时新建为 `REG_EXPAND_SZ`）；
//! - `add`：按完整路径去重（不分大小写、忽略末尾 `\`），已有就不动；
//! - `remove`：只删和给的目录相同的那几条，别的原样保留；
//! - 改了才写回，写回后广播 `WM_SETTINGCHANGE "Environment"`，新开的终端就能看到。
//!
//! 只在 Windows 上有；合并逻辑（[`merged`]）与平台无关，单测在任何平台都跑。

/// 子命令名（不进帮助）。
pub const SUBCOMMAND: &str = "__path";
const ADD: &str = "add";
const REMOVE: &str = "remove";
const SEPARATOR: char = ';';
const TRAILING: [char; 2] = ['\\', '/'];

pub const EXIT_OK: i32 = 0;
pub const EXIT_FAILED: i32 = 1;
pub const EXIT_USAGE: i32 = 2;

fn same(a: &str, b: &str) -> bool {
    let trim = |text: &str| text.trim().trim_end_matches(TRAILING).to_lowercase();
    trim(a) == trim(b)
}

/// 合并后的 PATH；不用改时 `None`。空条目（`;;`）丢掉。
pub fn merged(current: &str, dir: &str, add: bool) -> Option<String> {
    let entries: Vec<&str> = current
        .split(SEPARATOR)
        .filter(|item| !item.trim().is_empty())
        .collect();
    let present = entries.iter().any(|item| same(item, dir));
    let next: Vec<&str> = match (add, present) {
        (true, true) | (false, false) => return None,
        (true, false) => entries.into_iter().chain([dir]).collect(),
        (false, true) => entries
            .into_iter()
            .filter(|item| !same(item, dir))
            .collect(),
    };
    Some(next.join(&SEPARATOR.to_string()))
}

/// 解析 `__path` 之后的参数：`(是不是 add, 目录)`。
pub fn parse(args: &[String]) -> Option<(bool, &str)> {
    let [action, dir] = args else {
        return None;
    };
    let dir = dir.trim();
    if dir.is_empty() {
        return None;
    }
    match action.as_str() {
        ADD => Some((true, dir)),
        REMOVE => Some((false, dir)),
        _ => None,
    }
}

/// 跑子命令，返回退出码。
pub fn run(args: &[String]) -> i32 {
    let Some((add, dir)) = parse(args) else {
        return EXIT_USAGE;
    };
    match registry::update(dir, add) {
        Ok(()) => EXIT_OK,
        Err(error) => {
            eprintln!("[__path] {error}");
            EXIT_FAILED
        }
    }
}

#[cfg(windows)]
mod registry {
    use std::ptr;

    use windows_sys::Win32::Foundation::ERROR_FILE_NOT_FOUND;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_QUERY_VALUE, KEY_SET_VALUE, REG_EXPAND_SZ, REG_SZ,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
    };

    use super::merged;

    const ENVIRONMENT_KEY: &str = "Environment";
    const PATH_VALUE: &str = "Path";
    /// 广播最多等多久（毫秒）：有窗口挂住也不卡安装器。
    const BROADCAST_TIMEOUT_MS: u32 = 5000;
    const SUCCESS: u32 = 0;

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }

    struct Key(HKEY);

    impl Drop for Key {
        fn drop(&mut self) {
            // SAFETY: self.0 是 RegOpenKeyExW 成功打开的句柄，只关这一次。
            unsafe { RegCloseKey(self.0) };
        }
    }

    /// 读 `Path`：`(值类型, 内容)`；没有这个值时 `(REG_EXPAND_SZ, "")`。
    fn read(key: &Key, name: &[u16]) -> Result<(u32, String), String> {
        let mut kind = 0u32;
        let mut size = 0u32;
        // SAFETY: 先只问大小（数据指针为空），name 以 0 结尾。
        let status = unsafe {
            RegQueryValueExW(
                key.0,
                name.as_ptr(),
                ptr::null(),
                &mut kind,
                ptr::null_mut(),
                &mut size,
            )
        };
        if status == ERROR_FILE_NOT_FOUND {
            return Ok((REG_EXPAND_SZ, String::new()));
        }
        if status != SUCCESS {
            return Err(format!("query size: {status}"));
        }
        let mut buf = vec![0u16; (size as usize).div_ceil(2) + 1];
        let mut bytes = u32::try_from(buf.len() * 2).map_err(|error| error.to_string())?;
        // SAFETY: buf 至少 bytes 字节，可写。
        let status = unsafe {
            RegQueryValueExW(
                key.0,
                name.as_ptr(),
                ptr::null(),
                &mut kind,
                buf.as_mut_ptr().cast(),
                &mut bytes,
            )
        };
        if status != SUCCESS {
            return Err(format!("query: {status}"));
        }
        let len = buf.iter().position(|unit| *unit == 0).unwrap_or(buf.len());
        let kind = if kind == REG_SZ {
            REG_SZ
        } else {
            REG_EXPAND_SZ
        };
        Ok((kind, String::from_utf16_lossy(&buf[..len])))
    }

    pub(super) fn update(dir: &str, add: bool) -> Result<(), String> {
        let subkey = wide(ENVIRONMENT_KEY);
        let name = wide(PATH_VALUE);
        let mut handle: HKEY = ptr::null_mut();
        // SAFETY: subkey 以 0 结尾，handle 由系统写入。
        let status = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                0,
                KEY_QUERY_VALUE | KEY_SET_VALUE,
                &mut handle,
            )
        };
        if status != SUCCESS {
            return Err(format!("open: {status}"));
        }
        let key = Key(handle);
        let (kind, current) = read(&key, &name)?;
        let Some(next) = merged(&current, dir, add) else {
            return Ok(());
        };
        let data = wide(&next);
        let bytes = u32::try_from(data.len() * 2).map_err(|error| error.to_string())?;
        // SAFETY: data 以 0 结尾，长度按字节给（含结尾的 0）。
        let status =
            unsafe { RegSetValueExW(key.0, name.as_ptr(), 0, kind, data.as_ptr().cast(), bytes) };
        if status != SUCCESS {
            return Err(format!("set: {status}"));
        }
        broadcast();
        Ok(())
    }

    fn broadcast() {
        let environment = wide(ENVIRONMENT_KEY);
        let mut result = 0usize;
        // SAFETY: lParam 指向以 0 结尾的 "Environment"，调用期间一直有效；超时返回不阻塞。
        unsafe {
            SendMessageTimeoutW(
                HWND_BROADCAST,
                WM_SETTINGCHANGE,
                0,
                environment.as_ptr() as isize,
                SMTO_ABORTIFHUNG,
                BROADCAST_TIMEOUT_MS,
                &mut result,
            )
        };
    }
}

#[cfg(not(windows))]
mod registry {
    /// 只有 Windows 安装器会调；别的平台照参数错误处理之外一律失败。
    pub(super) fn update(_dir: &str, _add: bool) -> Result<(), String> {
        Err("__path is only available on Windows".to_owned())
    }
}

#[cfg(test)]
#[path = "path_env_tests.rs"]
mod tests;
