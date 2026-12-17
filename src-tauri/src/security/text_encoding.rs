//! 文本文件的编码识别与按原编码写回（编辑器与 agent 写文件共用）。
//!
//! 中文 Windows 上的 C/C++ 工程（Keil、VC6、老 Visual Studio）常是 GBK。读时 UTF-8
//! 失败再按 GBK 严格解码；写回已存在的 GBK 文件时按 GBK 编码，避免保存或 agent
//! 修改把整份文件悄悄转成 UTF-8，导致原工具链编译出乱码。纯 ASCII 文件视为 UTF-8。

use std::path::Path;

/// UTF-8 BOM 字节。
const UTF8_BOM: [u8; 3] = [0xEF, 0xBB, 0xBF];
/// 内容已自带 BOM 时的首字符（读取时 BOM 保留为 U+FEFF，随内容带回）。
const BOM_CHAR: char = '\u{feff}';
/// PowerShell 脚本扩展名（不分大小写）。PS 5.1 按系统 ANSI 代码页（中文系统为 GBK）读无 BOM
/// 脚本，含中文的 UTF-8 会被读坏（奇数字节尾吃掉换行，下一行并进注释）。
const POWERSHELL_SCRIPT_EXTENSIONS: &[&str] = &["ps1", "psm1", "psd1"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum TextEncoding {
    Utf8,
    Gbk,
}

/// UTF-8 优先，其次 GBK 严格解码；两者都失败（二进制等）返回 `None`。
pub(crate) fn decode_text(bytes: &[u8]) -> Option<(String, TextEncoding)> {
    if let Ok(text) = std::str::from_utf8(bytes) {
        return Some((text.to_owned(), TextEncoding::Utf8));
    }
    // GBK 解码器几乎接受任意双字节；含 NUL 的多半是二进制或 UTF-16，不冒认。
    if bytes.contains(&0) {
        return None;
    }
    encoding_rs::GBK
        .decode_without_bom_handling_and_without_replacement(bytes)
        .map(|text| (text.into_owned(), TextEncoding::Gbk))
}

/// 已有文件的编码；文件不存在或无法识别时按 UTF-8。
fn existing_encoding(bytes: Option<&[u8]>) -> TextEncoding {
    bytes
        .and_then(decode_text)
        .map_or(TextEncoding::Utf8, |(_, encoding)| encoding)
}

/// Agent 写本地文件 `path`：按目标文件现有编码（`existing` 为其当前字节，不存在传 `None`）
/// 编码新内容，PowerShell 脚本按 [`encode_for_local_agent`] 补 BOM。
pub(crate) fn encode_like_existing(
    path: &Path,
    existing: Option<&[u8]>,
    content: &str,
) -> Result<Vec<u8>, String> {
    encode_for_local_agent(path, content, existing_encoding(existing))
}

/// Agent 写本地文件的最终字节：按 `encoding` 编码；目标是 PowerShell 脚本、最终编码为 UTF-8、
/// 内容含非 ASCII 且还没有 BOM 时，在开头补 UTF-8 BOM。GBK 等原编码、纯 ASCII、其他扩展名不动；
/// SSH 远端写入与编辑器保存走 `encode_as_detected`，不经过这里。
pub(crate) fn encode_for_local_agent(
    path: &Path,
    content: &str,
    encoding: TextEncoding,
) -> Result<Vec<u8>, String> {
    let bytes = encode_text(content, encoding)?;
    if !powershell_script_needs_bom(path, encoding, content) {
        return Ok(bytes);
    }
    let mut with_bom = Vec::with_capacity(UTF8_BOM.len() + bytes.len());
    with_bom.extend_from_slice(&UTF8_BOM);
    with_bom.extend_from_slice(&bytes);
    Ok(with_bom)
}

fn powershell_script_needs_bom(path: &Path, encoding: TextEncoding, content: &str) -> bool {
    encoding == TextEncoding::Utf8
        && !content.is_ascii()
        && !content.starts_with(BOM_CHAR)
        && path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| {
                POWERSHELL_SCRIPT_EXTENSIONS
                    .iter()
                    .any(|known| ext.eq_ignore_ascii_case(known))
            })
}

/// 按编码写出字节；GBK 表示不了的字符（如 emoji）报错，不静默替换成 `?`。
pub(crate) fn encode_text(content: &str, encoding: TextEncoding) -> Result<Vec<u8>, String> {
    match encoding {
        TextEncoding::Utf8 => Ok(content.as_bytes().to_vec()),
        TextEncoding::Gbk => {
            let (bytes, _, had_errors) = encoding_rs::GBK.encode(content);
            if had_errors {
                return Err(
                    "文件原编码为 GBK，新内容含 GBK 无法表示的字符（如 emoji），未写入".into(),
                );
            }
            Ok(bytes.into_owned())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gbk(text: &str) -> Vec<u8> {
        encoding_rs::GBK.encode(text).0.into_owned()
    }

    #[test]
    fn gbk_c_source_is_decoded_and_round_trips() {
        let source = "/* 中文注释 */\nprintf(\"你好\\n\");\n";
        let bytes = gbk(source);
        assert_eq!(
            decode_text(&bytes),
            Some((source.to_string(), TextEncoding::Gbk))
        );
        assert_eq!(encode_text(source, TextEncoding::Gbk).unwrap(), bytes);
    }

    #[test]
    fn utf8_and_ascii_stay_utf8_and_binary_is_rejected() {
        assert_eq!(
            existing_encoding(Some("中文".as_bytes())),
            TextEncoding::Utf8
        );
        assert_eq!(existing_encoding(Some(b"int main;")), TextEncoding::Utf8);
        assert_eq!(existing_encoding(None), TextEncoding::Utf8);
        assert_eq!(decode_text(&[0xFF, 0xFE, 0x00, 0x81]), None);
    }

    #[test]
    fn writes_follow_the_existing_file_encoding() {
        let c_file = Path::new("a.c");
        let old = gbk("// 旧注释\n");
        assert_eq!(
            encode_like_existing(c_file, Some(&old), "// 新注释\n").unwrap(),
            gbk("// 新注释\n")
        );
        let utf8 = "// 注释\n".as_bytes();
        assert_eq!(
            encode_like_existing(c_file, Some(utf8), "// 新\n").unwrap(),
            "// 新\n".as_bytes()
        );
        assert_eq!(
            encode_like_existing(c_file, None, "新文件").unwrap(),
            "新文件".as_bytes()
        );
    }

    #[test]
    fn gbk_write_refuses_unrepresentable_characters() {
        let old = gbk("中文");
        assert!(encode_like_existing(Path::new("a.c"), Some(&old), "表情😀").is_err());
    }
}

/// 截断点最多切进一个字符的字节数：UTF-8 最长 4 字节、GB18030 四字节码最长 4 字节，
/// 残缺尾巴至多 3 字节。
const PARTIAL_CHAR_MAX_TAIL: usize = 3;
/// GBK / GB18030 首字节范围；落在末尾的首字节说明后续字节被截掉了。
const GBK_LEAD_BYTE_MIN: u8 = 0x81;
const GBK_LEAD_BYTE_MAX: u8 = 0xFE;

/// 解码文件开头的一段字节（`fs_read_text_head` 用）。
///
/// `truncated == false` 时这段就是完整文件，行为与 [`decode_text`] 相同。截断时末尾
/// 可能停在半个字符上：UTF-8 只在"末尾不完整"（`error_len() == None`）时去掉残缺的
/// 1～3 字节；GBK 只在末尾是孤立首字节时去掉它。不对中间的非法字节做宽容，
/// 二进制照样返回 `None`。
pub(crate) fn decode_text_prefix(bytes: &[u8], truncated: bool) -> Option<(String, TextEncoding)> {
    if !truncated {
        return decode_text(bytes);
    }
    match std::str::from_utf8(bytes) {
        Ok(text) => return Some((text.to_owned(), TextEncoding::Utf8)),
        Err(e) if e.error_len().is_none() => {
            let valid = &bytes[..e.valid_up_to()];
            if bytes.len() - valid.len() <= PARTIAL_CHAR_MAX_TAIL {
                // valid_up_to 之前保证是合法 UTF-8。
                return std::str::from_utf8(valid)
                    .ok()
                    .map(|text| (text.to_owned(), TextEncoding::Utf8));
            }
        }
        Err(_) => {}
    }
    if bytes.contains(&0) {
        return None;
    }
    if let Some(decoded) = decode_gbk_strict(bytes) {
        return Some(decoded);
    }
    // 从末尾往回找：被切掉的那个字符以首字节开头，去掉它和它之后的残片。
    (1..=PARTIAL_CHAR_MAX_TAIL.min(bytes.len()))
        .filter(|&tail| is_gbk_lead_byte(bytes[bytes.len() - tail]))
        .find_map(|tail| decode_gbk_strict(&bytes[..bytes.len() - tail]))
}

fn is_gbk_lead_byte(byte: u8) -> bool {
    (GBK_LEAD_BYTE_MIN..=GBK_LEAD_BYTE_MAX).contains(&byte)
}

fn decode_gbk_strict(bytes: &[u8]) -> Option<(String, TextEncoding)> {
    encoding_rs::GBK
        .decode_without_bom_handling_and_without_replacement(bytes)
        .map(|text| (text.into_owned(), TextEncoding::Gbk))
}

#[cfg(test)]
mod prefix_tests {
    use super::*;

    fn gbk(text: &str) -> Vec<u8> {
        encoding_rs::GBK.encode(text).0.into_owned()
    }

    #[test]
    fn untruncated_prefix_matches_decode_text() {
        let bytes = "完整文件\n".as_bytes();
        assert_eq!(decode_text_prefix(bytes, false), decode_text(bytes));
        // 未截断时末尾残缺就是坏文件，不替它裁剪（"中" 的 UTF-8 去掉末字节后再接 NUL）。
        let mut broken = "a中".as_bytes()[..3].to_vec();
        broken.push(0);
        assert_eq!(decode_text_prefix(&broken, false), None);
    }

    #[test]
    fn utf8_cut_inside_multibyte_char_drops_partial_tail() {
        // 字节布局：a b | 中(2..5) | 文(5..8) | 😀(8..12)。
        let full = "ab中文😀".as_bytes();
        let cases: [(usize, &str); 8] = [
            (3, "ab"),
            (4, "ab"),
            (5, "ab中"),
            (6, "ab中"),
            (7, "ab中"),
            (9, "ab中文"),
            (10, "ab中文"),
            (11, "ab中文"),
        ];
        for (cut, expected) in cases {
            let (text, encoding) = decode_text_prefix(&full[..cut], true).unwrap();
            assert_eq!(encoding, TextEncoding::Utf8);
            assert_eq!(text, expected, "cut={cut}");
        }
    }

    #[test]
    fn gbk_cut_after_lead_byte_drops_it() {
        let full = gbk("int a; // 中文注释");
        let cut = full.len() - 1;
        assert!(is_gbk_lead_byte(full[cut - 1]));
        let (text, encoding) = decode_text_prefix(&full[..cut], true).unwrap();
        assert_eq!(encoding, TextEncoding::Gbk);
        assert_eq!(text, "int a; // 中文注");
        // 恰好切在字符边界上不丢字。
        let (text, _) = decode_text_prefix(&full[..cut - 1], true).unwrap();
        assert_eq!(text, "int a; // 中文注");
    }

    #[test]
    fn binary_prefix_is_rejected() {
        assert_eq!(decode_text_prefix(&[0xFF, 0xFE, 0x00, 0x81], true), None);
        assert_eq!(
            decode_text_prefix(&[0x00, 0x9F, 0x92, 0x96, 0xC0], true),
            None
        );
    }
}
