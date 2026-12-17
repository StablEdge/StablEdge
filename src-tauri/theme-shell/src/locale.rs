//! 系统 UI 语言（不是区域格式），用来挑 manifest 里的本地化名称和描述。

use crate::constants::{FALLBACK_LOCALE, LOCALE_NAME_CAPACITY, LOCALE_NAME_FLAGS};
use windows::Win32::Globalization::{GetUserDefaultUILanguage, LCIDToLocaleName};

pub fn ui_locale() -> String {
    // SAFETY: 无参数、无副作用。
    let language = unsafe { GetUserDefaultUILanguage() };
    let mut buffer = [0u16; LOCALE_NAME_CAPACITY];
    // LANGID 直接当 LCID 用：MAKELCID(lang, SORT_DEFAULT) 的排序位是 0。
    // SAFETY: `buffer` 是本地数组，长度随切片一起传入，系统不会越界写。
    let written = unsafe {
        LCIDToLocaleName(
            u32::from(language),
            Some(buffer.as_mut_slice()),
            LOCALE_NAME_FLAGS,
        )
    };
    // 返回值含结尾 NUL；0 表示失败。
    let name = usize::try_from(written)
        .ok()
        .and_then(|count| count.checked_sub(1))
        .and_then(|length| buffer.get(..length))
        .filter(|chars| !chars.is_empty())
        .map(String::from_utf16_lossy);
    name.unwrap_or_else(|| FALLBACK_LOCALE.to_owned())
}
