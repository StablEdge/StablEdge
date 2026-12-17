//! 连上宿主之前按系统语言环境猜界面语言（启动屏、连接失败、命令行输出）。
//!
//! 和宿主 `commands/app_info.rs::app_get_system_locale` 同一个来源：Windows 取用户区域
//! （`GetUserDefaultLocaleName`），其他平台取 `LC_ALL` / `LC_MESSAGES` / `LANG`。
//! Windows 上没取到时也看一眼环境变量（Git Bash、WSL 互通等会设）。

/// 按顺序看的环境变量；值形如 `zh_CN.UTF-8`、`en_US`。
const ENV_KEYS: [&str; 4] = ["LC_ALL", "LC_MESSAGES", "LANG", "LANGUAGE"];
/// POSIX 缺省区域，不代表任何语言。
const NEUTRAL: [&str; 2] = ["C", "POSIX"];

/// 原始系统语言标签（未映射）；取不到返回 `None`。
pub(super) fn raw_tag() -> Option<String> {
    windows_tag().or_else(env_tag)
}

fn env_tag() -> Option<String> {
    ENV_KEYS.iter().find_map(|key| {
        let raw = std::env::var(key).ok()?;
        clean(&raw)
    })
}

/// `zh_CN.UTF-8@euro` → `zh-CN`；`LANGUAGE` 的 `a:b` 取第一个；`C` / `POSIX` / 空当没有。
pub(super) fn clean(raw: &str) -> Option<String> {
    let first = raw.split(':').next().unwrap_or_default();
    let tag = first
        .split(['.', '@'])
        .next()
        .unwrap_or_default()
        .trim()
        .replace('_', "-");
    if tag.is_empty() || NEUTRAL.contains(&tag.as_str()) {
        None
    } else {
        Some(tag)
    }
}

#[cfg(windows)]
fn windows_tag() -> Option<String> {
    /// Win32 `LOCALE_NAME_MAX_LENGTH`。
    const LOCALE_NAME_MAX_LENGTH: usize = 85;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetUserDefaultLocaleName(name: *mut u16, len: i32) -> i32;
    }
    let mut buf = [0u16; LOCALE_NAME_MAX_LENGTH];
    // SAFETY: 传入的长度就是缓冲区长度；API 最多写这么多个 u16（含结尾 0），返回写入个数。
    let len = unsafe { GetUserDefaultLocaleName(buf.as_mut_ptr(), LOCALE_NAME_MAX_LENGTH as i32) };
    if len <= 1 {
        return None;
    }
    let len = usize::try_from(len - 1).ok()?.min(LOCALE_NAME_MAX_LENGTH);
    clean(&String::from_utf16_lossy(&buf[..len]))
}

#[cfg(not(windows))]
fn windows_tag() -> Option<String> {
    None
}
