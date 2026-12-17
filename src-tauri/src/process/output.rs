//! 子进程输出解码（UTF-8 优先，Windows 回退 GBK）的单一来源。
//!
//! `shell_execute`（一次性）与 terminal session（常驻）都消费控制台子进程的
//! 原始字节。Windows 控制台默认非 UTF-8（中文环境多为 GBK/CP936），直接
//! `String::from_utf8_lossy` 会把中文输出糊成乱码。两处共用本解码逻辑，避免
//! 双源实现漂移。
//!
//! 同一段输出可能混有 UTF-8 与 GBK 的程序行，且流式/尾部切片会从字符中间下刀，
//! 所以按行判定编码，并容忍首行开头、末行结尾被截断的半个 UTF-8 字符。

use std::borrow::Cow;

/// 把子进程原始输出字节解码为字符串：逐行 UTF-8 优先；失败的行在 Windows
/// 回退 GBK，其它平台用 lossy。
pub(crate) fn decode_console_bytes(raw: &[u8]) -> String {
    if let Ok(s) = std::str::from_utf8(raw) {
        return s.to_owned();
    }
    let lines: Vec<&[u8]> = raw.split_inclusive(|b| *b == b'\n').collect();
    let last = lines.len().saturating_sub(1);
    lines
        .iter()
        .enumerate()
        .map(|(i, line)| decode_line(line, i == 0, i == last))
        .collect()
}

/// 字节串末尾不完整 UTF-8 序列的长度（流式切段时留到下一段）。
pub(crate) fn incomplete_utf8_suffix_len(bytes: &[u8]) -> usize {
    match std::str::from_utf8(bytes) {
        Err(e) if e.error_len().is_none() => bytes.len() - e.valid_up_to(),
        _ => 0,
    }
}

fn decode_line(line: &[u8], first: bool, last: bool) -> Cow<'_, str> {
    if let Ok(s) = std::str::from_utf8(line) {
        return Cow::Borrowed(s);
    }
    let start = if first {
        line.iter()
            .take(3)
            .take_while(|b| (**b & 0xC0) == 0x80)
            .count()
    } else {
        0
    };
    let body = &line[start..];
    let end = if last {
        body.len() - incomplete_utf8_suffix_len(body)
    } else {
        body.len()
    };
    if let Ok(s) = std::str::from_utf8(&body[..end]) {
        return Cow::Borrowed(s);
    }
    fallback_decode(line)
}

fn fallback_decode(line: &[u8]) -> Cow<'_, str> {
    if cfg!(target_os = "windows") {
        encoding_rs::GBK.decode(line).0
    } else {
        String::from_utf8_lossy(line)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf8_sliced_mid_character_is_not_decoded_as_gbk() {
        let text = "中文输出\n第二行结果\n".as_bytes();
        assert_eq!(decode_console_bytes(&text[1..]), "文输出\n第二行结果\n");
        assert_eq!(
            decode_console_bytes(&text[..text.len() - 2]),
            "中文输出\n第二行结"
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn mixed_utf8_and_gbk_lines_decode_independently() {
        let (gbk, _, _) = encoding_rs::GBK.encode("旧工具输出\n");
        let mut raw = "新工具输出\n".as_bytes().to_vec();
        raw.extend_from_slice(&gbk);
        assert_eq!(decode_console_bytes(&raw), "新工具输出\n旧工具输出\n");
    }

    #[test]
    fn incomplete_suffix_length_counts_only_trailing_partial_character() {
        let text = "ab中".as_bytes();
        assert_eq!(incomplete_utf8_suffix_len(text), 0);
        assert_eq!(incomplete_utf8_suffix_len(&text[..3]), 1);
        assert_eq!(incomplete_utf8_suffix_len(&text[..4]), 2);
    }
}
