//! macOS 系统版本（Darwin 主版本）读取，供按系统版本降级的功能共用。
//!
//! 原先只在 `agent_browser::backend::webkit_store` 里用（WKWebsiteDataStore 标识需要 macOS 14），
//! Intel 包把最低系统降到 macOS 12 后，内置「电脑控制」插件也要按版本跳过（保护清单 §38），
//! 于是提到这里；`webkit_store` 通过 re-export 保持原调用方不变。
//!
//! Darwin 主版本与 macOS 的对应：20 = 11、21 = 12、22 = 13、23 = 14、24 = 15、25 = 26。

/// 从 `kern.osrelease`（如 `23.4.0`）取 Darwin 主版本。
pub(crate) fn parse_darwin_major(release: &str) -> Option<u32> {
    release.trim().split('.').next()?.parse().ok()
}

/// 当前内核的 Darwin 主版本；读不到返回 `None`。
pub(crate) fn darwin_major() -> Option<u32> {
    static CACHE: std::sync::OnceLock<Option<u32>> = std::sync::OnceLock::new();
    *CACHE.get_or_init(|| {
        let mut buf = [0u8; 64];
        let mut len = buf.len();
        // SAFETY: 名字是 NUL 结尾的常量；输出缓冲与长度由我们持有，内核不会写越界。
        let rc = unsafe {
            libc::sysctlbyname(
                c"kern.osrelease".as_ptr(),
                buf.as_mut_ptr().cast(),
                &mut len,
                std::ptr::null_mut(),
                0,
            )
        };
        if rc != 0 {
            return None;
        }
        let raw = &buf[..len.min(buf.len())];
        let text = std::str::from_utf8(raw).ok()?.trim_end_matches('\0');
        parse_darwin_major(text)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_darwin_release() {
        assert_eq!(parse_darwin_major("23.4.0"), Some(23));
        assert_eq!(parse_darwin_major(" 21.6.0\n"), Some(21));
        assert_eq!(parse_darwin_major(""), None);
        assert_eq!(parse_darwin_major("x.1"), None);
        // 本机能读到内核版本（最低支持 macOS 12 = Darwin 21；开发机至少 macOS 11 = Darwin 20）。
        assert!(darwin_major().is_some_and(|v| v >= 20));
    }
}
