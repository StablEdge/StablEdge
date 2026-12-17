//! 文本读取的底层辅助：按行区间有界读取、编码解码、二进制识别。从 `io.rs` 拆出，
//! 让上层只保留路径校验与读写编排。

use super::*;

pub(super) async fn read_bounded_line_range(
    path: &Path,
    offset: usize,
    limit: Option<usize>,
    max_bytes: usize,
    file_size: u64,
) -> Result<(Vec<u8>, bool, bool, bool), SecurityError> {
    let file = tokio::fs::File::open(path)
        .await
        .map_err(SecurityError::Io)?;
    let mut reader = BufReader::new(file);
    let mut chunk = [0_u8; 16 * 1024];
    let mut content = Vec::with_capacity(max_bytes.min(16 * 1024));
    let mut consumed = 0_u64;
    let mut current_line = 0_usize;
    let mut returned_complete_lines = 0_usize;
    let mut has_start = offset == 0;

    loop {
        let read = reader.read(&mut chunk).await.map_err(SecurityError::Io)?;
        if read == 0 {
            return Ok((content, has_start, false, false));
        }
        for byte in &chunk[..read] {
            consumed = consumed.saturating_add(1);
            if !has_start {
                if *byte == b'\n' {
                    current_line = current_line.saturating_add(1);
                    has_start = current_line >= offset;
                }
                continue;
            }

            if *byte == b'\n' {
                returned_complete_lines = returned_complete_lines.saturating_add(1);
                if limit.is_some_and(|value| returned_complete_lines >= value) {
                    return Ok((content, true, consumed < file_size, false));
                }
            }
            if content.len() >= max_bytes {
                return Ok((content, true, true, true));
            }
            content.push(*byte);
        }
    }
}

pub(super) fn trim_incomplete_utf8_tail(raw: &mut Vec<u8>) {
    if let Err(error) = std::str::from_utf8(raw) {
        if error.error_len().is_none() {
            raw.truncate(error.valid_up_to());
        }
    }
}

pub(super) fn decode_bytes(raw: &[u8], encoding_name: &str) -> Result<String, SecurityError> {
    let label = encoding_name.to_ascii_lowercase();
    let enc = match label.as_str() {
        "gbk" | "gb2312" | "gb18030" | "chinese" => encoding_rs::GBK,
        "shift_jis" | "sjis" => encoding_rs::SHIFT_JIS,
        "euc-kr" | "korean" => encoding_rs::EUC_KR,
        "big5" => encoding_rs::BIG5,
        "latin1" | "iso-8859-1" => encoding_rs::WINDOWS_1252,
        "utf-8" | "utf8" => {
            return String::from_utf8(raw.to_vec())
                .map_err(|e| SecurityError::Validation(format!("UTF-8 decode error: {}", e)));
        }
        other => {
            return encoding_rs::Encoding::for_label(other.as_bytes())
                .map(|enc| enc.decode(raw).0.into_owned())
                .ok_or_else(|| SecurityError::Validation(format!("Unknown encoding: {}", other)));
        }
    };
    Ok(enc.decode(raw).0.into_owned())
}

/// Known binary extensions → specific guidance for the LLM
pub(super) fn binary_file_hint(path: &std::path::Path) -> Option<String> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    let (kind, lib) = match ext.as_str() {
        "pdf" => ("PDF 文档", "pdfplumber"),
        "docx" => ("Word 文档", "python-docx"),
        "xlsx" | "xls" => ("Excel 表格", "openpyxl"),
        "pptx" => ("PPT 演示文稿", "python-pptx"),
        "zip" | "rar" | "7z" | "tar" | "gz" => ("压缩包", "zipfile / tarfile"),
        // svg 是 XML 文本，不在此列：view_image 会让模型改用 text_file 读取它。
        "png" | "jpg" | "jpeg" | "gif" | "bmp" | "webp" | "ico" => {
            ("图片", "Pillow (PIL) 或 analyze_image 工具")
        }
        "mp3" | "wav" | "flac" | "ogg" | "aac" => ("音频", "pydub / wave"),
        "mp4" | "avi" | "mkv" | "mov" | "wmv" => ("视频", "moviepy / ffmpeg"),
        "exe" | "dll" | "so" | "dylib" => ("可执行/库文件", "无法处理"),
        _ => return None,
    };
    let p = path.display();
    Some(format!(
        "[{kind}，无法作为纯文本读取]\n\
         文件: {p}\n\
         请使用 shell_execute 运行 Python 配合 {lib} 读取和处理此文件。"
    ))
}

/// Heuristic: if the first 8KB contains too many non-text bytes, it's binary
pub(super) fn looks_like_binary(data: &[u8]) -> bool {
    let check_len = data.len().min(8192);
    let slice = &data[..check_len];
    // 命中 NUL 或 [0x01, 0x07] 区段（不可见控制字符）即视为非文本。
    // `b == 0 || b < 0x08` 已蕴含 `b != 0x00` 那一支，clippy `nonminimal_bool`。
    let non_text = slice.iter().filter(|&&b| b == 0 || b < 0x08).count();
    non_text > check_len / 10
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn svg_is_readable_as_text_but_rasters_are_not() {
        for name in ["logo.svg", "Logo.SVG"] {
            assert!(
                binary_file_hint(std::path::Path::new(name)).is_none(),
                "{name}"
            );
        }
        for name in ["a.png", "B.JPG", "c.bmp"] {
            assert!(
                binary_file_hint(std::path::Path::new(name)).is_some(),
                "{name}"
            );
        }
    }
}
