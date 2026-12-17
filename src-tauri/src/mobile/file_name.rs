//! 手机发来的文件名落盘前的清洗：全平台同一套规则（按 Windows 最严的口径），
//! mac 上也这样做，同一个文件在两端得到同一个名字。
//!
//! 规则依次为：只取最后一段（去掉路径）→ 去控制字符 → 把 Windows 不允许的字符换成 `_` →
//! 截长度 → 去首尾空白、开头的点、结尾的点和空格 → Windows 保留设备名（含带扩展名，如 `con.txt`，
//! 大小写不敏感）前加 `_` → 清空了就用 [`FALLBACK_FILE_NAME`]。剪贴板虚拟文件（0010）同用这套规则。

/// 文件名最多保留的字符数。
const MAX_NAME_CHARS: usize = 200;
/// 文件名里不允许出现的字符（Windows 口径），统一替换为 [`RESERVED_CHAR_REPLACEMENT`]。
const RESERVED_FILE_NAME_CHARS: &[char] = &[':', '*', '?', '"', '<', '>', '|', '/', '\\'];
const RESERVED_CHAR_REPLACEMENT: char = '_';
/// 路径分隔符：只取最后一段，`../` 之类不会带出收件箱。
const PATH_SEPARATORS: [char; 2] = ['/', '\\'];
/// 开头要去掉的字符（隐藏文件前缀）。
const LEADING_STRIP_CHAR: char = '.';
/// 结尾要去掉的字符：Windows 会静默吃掉结尾的点和空格，导致名字对不上。
const TRAILING_STRIP_CHARS: &[char] = &['.', ' '];
/// Windows 保留设备名（不含扩展名部分，大小写不敏感）。
const WINDOWS_RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];
/// 保留设备名前加的前缀。
const RESERVED_NAME_PREFIX: char = '_';
/// 扩展名分隔符：`con.txt` 的设备名部分是第一个点之前。
const EXTENSION_SEPARATOR: char = '.';
/// 清洗后为空时使用的名字。
const FALLBACK_FILE_NAME: &str = "file";

pub(crate) fn clean_file_name(raw: &str) -> String {
    let base = raw.rsplit(PATH_SEPARATORS).next().unwrap_or_default();
    let replaced: String = base
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| {
            if RESERVED_FILE_NAME_CHARS.contains(&c) {
                RESERVED_CHAR_REPLACEMENT
            } else {
                c
            }
        })
        .take(MAX_NAME_CHARS)
        .collect();
    let cleaned = replaced
        .trim_start_matches(|c: char| c == LEADING_STRIP_CHAR || c.is_whitespace())
        .trim_end_matches(|c: char| TRAILING_STRIP_CHARS.contains(&c) || c.is_whitespace());
    if cleaned.is_empty() {
        return FALLBACK_FILE_NAME.into();
    }
    if is_windows_reserved(cleaned) {
        format!("{RESERVED_NAME_PREFIX}{cleaned}")
    } else {
        cleaned.to_owned()
    }
}

/// 名字（第一个点之前的部分）是不是 Windows 保留设备名，大小写不敏感；子代理报告存入项目
/// （`security::subagent_report_save`）同用这一判定。
pub(crate) fn is_windows_reserved(name: &str) -> bool {
    let stem = name.split(EXTENSION_SEPARATOR).next().unwrap_or_default();
    WINDOWS_RESERVED_NAMES
        .iter()
        .any(|reserved| stem.eq_ignore_ascii_case(reserved))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_names_are_reduced_to_a_safe_basename() {
        assert_eq!(clean_file_name("../../etc/passwd"), "passwd");
        assert_eq!(clean_file_name("C:\\x\\.hidden"), "hidden");
        assert_eq!(clean_file_name(""), "file");
    }

    #[test]
    fn reserved_characters_become_underscores() {
        assert_eq!(
            clean_file_name("a:b*c?d\"e<f>g|h.txt"),
            "a_b_c_d_e_f_g_h.txt"
        );
        assert_eq!(clean_file_name("报告：v2?.pdf"), "报告：v2_.pdf");
        assert_eq!(clean_file_name("???"), "___");
    }

    #[test]
    fn control_characters_are_dropped() {
        assert_eq!(clean_file_name("a\u{0}b\u{7}\nc.txt"), "abc.txt");
    }

    #[test]
    fn trailing_dots_and_spaces_are_trimmed() {
        assert_eq!(clean_file_name("notes.txt. . "), "notes.txt");
        assert_eq!(clean_file_name("draft..."), "draft");
        assert_eq!(clean_file_name("  name  "), "name");
        assert_eq!(clean_file_name(". ."), "file");
    }

    #[test]
    fn leading_dots_are_trimmed() {
        assert_eq!(clean_file_name("..env"), "env");
        assert_eq!(clean_file_name(". hidden"), "hidden");
    }

    #[test]
    fn windows_reserved_names_get_a_prefix() {
        for name in WINDOWS_RESERVED_NAMES {
            assert_eq!(clean_file_name(name), format!("_{name}"));
        }
        assert_eq!(clean_file_name("con"), "_con");
        assert_eq!(clean_file_name("con.txt"), "_con.txt");
        assert_eq!(clean_file_name("Lpt9.tar.gz"), "_Lpt9.tar.gz");
        assert_eq!(clean_file_name("nul."), "_nul");
        assert_eq!(clean_file_name("dir/AUX.log"), "_AUX.log");
    }

    #[test]
    fn names_that_only_resemble_reserved_ones_are_kept() {
        assert_eq!(clean_file_name("console.txt"), "console.txt");
        assert_eq!(clean_file_name("COM10"), "COM10");
        assert_eq!(clean_file_name("LPT0.txt"), "LPT0.txt");
        assert_eq!(clean_file_name("my-con.txt"), "my-con.txt");
    }

    #[test]
    fn long_names_are_capped() {
        let long = "a".repeat(MAX_NAME_CHARS * 2);
        assert_eq!(clean_file_name(&long).chars().count(), MAX_NAME_CHARS);
    }
}
