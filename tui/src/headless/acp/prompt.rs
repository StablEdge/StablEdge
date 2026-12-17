//! `session/prompt` 的内容块 → `turn.send` 的 `text` 和 `attachments`（对齐稿 v1.1 §3）：
//! - `text` 原样；`resource_link` 写成本机路径（`file://`）或原 URI；`resource` 的文本内联（超过
//!   [`RESOURCE_TEXT_MAX`] 截断并注明），二进制只写出处；
//! - `image`（base64）落成临时文件：系统临时目录下本进程的私有目录（Unix 0700），一轮一个子目录，
//!   这一轮结束删；张数、大小同宿主上限（桥协议 §4.13「图片附件」），超了整条不发、回 -32602。

use std::io;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use super::rpc::RpcError;
use super::schema::{ContentBlock, EmbeddedResource};
use crate::i18n::t;

/// 内联资源文本最多多少字节。
pub const RESOURCE_TEXT_MAX: usize = 256 * BYTES_PER_KIB;
/// 一轮最多几张图、每张最大多少字节（同宿主 `turn_attachments.rs`）。
pub const IMAGE_COUNT_MAX: usize = 10;
pub const IMAGE_BYTES_MAX: usize = 20 * BYTES_PER_MIB;
const BYTES_PER_KIB: usize = 1024;
const BYTES_PER_MIB: usize = 1024 * BYTES_PER_KIB;
/// 各块之间空一行。
const PART_SEPARATOR: &str = "\n\n";
const FENCE: &str = "```";
const FILE_SCHEME: &str = "file://";
const LOCAL_HOST: &str = "localhost";
/// 支持的图片类型和落盘扩展名（宿主白名单的子集）。
const IMAGE_TYPES: [(&str, &str); 6] = [
    ("image/png", "png"),
    ("image/jpeg", "jpg"),
    ("image/jpg", "jpg"),
    ("image/gif", "gif"),
    ("image/webp", "webp"),
    ("image/bmp", "bmp"),
];
const ATTACHMENT_PATH: &str = "path";
const ATTACHMENT_MIME: &str = "mime_type";
const SCRATCH_PREFIX: &str = "stabledge-acp";
const IMAGE_FILE_PREFIX: &str = "image";
#[cfg(unix)]
const PRIVATE_DIR_MODE: u32 = 0o700;

/// 翻好的一条。
#[derive(Debug, PartialEq)]
pub struct Prompt {
    pub text: String,
    pub attachments: Vec<Value>,
    /// 图片落在哪（没有图为 `None`），这一轮结束删。
    pub dir: Option<PathBuf>,
}

/// 本进程的临时目录（用到图片才建），进程结束时整个删。
#[derive(Debug, Default)]
pub struct Scratch {
    root: Option<PathBuf>,
    next_turn: u64,
}

impl Scratch {
    /// 新的一轮子目录。
    fn turn_dir(&mut self) -> io::Result<PathBuf> {
        let root = match &self.root {
            Some(root) => root.clone(),
            None => {
                let stamp = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|elapsed| elapsed.as_nanos())
                    .unwrap_or_default();
                let name = format!("{SCRATCH_PREFIX}-{}-{stamp}", std::process::id());
                let root = std::env::temp_dir().join(name);
                create_private_dir(&root)?;
                self.root = Some(root.clone());
                root
            }
        };
        self.next_turn += 1;
        let dir = root.join(self.next_turn.to_string());
        create_private_dir(&dir)?;
        Ok(dir)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        if let Some(root) = &self.root {
            let _ = std::fs::remove_dir_all(root);
        }
    }
}

/// 删一轮的图片目录（删不掉就留给进程退出时整个删）。
pub fn discard(dir: Option<&Path>) {
    if let Some(dir) = dir {
        let _ = std::fs::remove_dir_all(dir);
    }
}

/// 不跟随已有目录（不用 `recursive`）：同名目录已存在就失败，免得写进别人预先建好的目录。
fn create_private_dir(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new()
            .mode(PRIVATE_DIR_MODE)
            .create(path)
    }
    #[cfg(not(unix))]
    {
        std::fs::DirBuilder::new().create(path)
    }
}

/// 一张图：类型、扩展名、解出来的字节。
struct Image {
    mime: String,
    ext: &'static str,
    bytes: Vec<u8>,
}

/// 内容块 → 正文和附件。先全部校验（图片张数、类型、大小），通过了才落盘。
pub fn build(blocks: &[ContentBlock], scratch: &mut Scratch) -> Result<Prompt, RpcError> {
    let mut parts = Vec::new();
    let mut images = Vec::new();
    for block in blocks {
        match block {
            ContentBlock::Text { text } => parts.push(text.clone()),
            ContentBlock::ResourceLink { uri, .. } => parts.push(local_or_uri(uri)),
            ContentBlock::Resource { resource } => parts.push(resource_text(resource)),
            ContentBlock::Image { data, mime_type } => {
                if images.len() == IMAGE_COUNT_MAX {
                    return Err(RpcError::invalid_params(t!(
                        "tui:acp.tooManyImages",
                        count = IMAGE_COUNT_MAX
                    )));
                }
                images.push(decode_image(data, mime_type)?);
            }
            ContentBlock::Unsupported => {
                return Err(RpcError::invalid_params(t("tui:acp.unsupportedContent")));
            }
        }
    }
    let mut text = parts
        .iter()
        .map(|part| part.trim_end())
        .filter(|part| !part.trim().is_empty())
        .collect::<Vec<_>>()
        .join(PART_SEPARATOR);
    if text.is_empty() {
        if images.is_empty() {
            return Err(RpcError::invalid_params(t("tui:acp.emptyPrompt")));
        }
        text = t("tui:acp.imagesOnly");
    }
    if images.is_empty() {
        return Ok(Prompt {
            text,
            attachments: Vec::new(),
            dir: None,
        });
    }
    let dir = scratch.turn_dir().map_err(write_failed)?;
    let mut attachments = Vec::new();
    for (index, image) in images.iter().enumerate() {
        let path = dir.join(format!("{IMAGE_FILE_PREFIX}-{}.{}", index + 1, image.ext));
        if let Err(error) = std::fs::write(&path, &image.bytes) {
            discard(Some(&dir));
            return Err(write_failed(error));
        }
        attachments.push(json!({
            ATTACHMENT_PATH: path.to_string_lossy(),
            ATTACHMENT_MIME: image.mime,
        }));
    }
    Ok(Prompt {
        text,
        attachments,
        dir: Some(dir),
    })
}

fn write_failed(error: io::Error) -> RpcError {
    RpcError::new(super::rpc::errors::INTERNAL, error.to_string())
}

fn decode_image(data: &str, mime_type: &str) -> Result<Image, RpcError> {
    let mime = mime_type.trim().to_ascii_lowercase();
    let ext = IMAGE_TYPES
        .iter()
        .find(|(known, _)| *known == mime)
        .map(|(_, ext)| *ext)
        .ok_or_else(|| RpcError::invalid_params(t!("tui:acp.imageType", mime = mime_type)))?;
    let bytes =
        decode_base64(data).ok_or_else(|| RpcError::invalid_params(t("tui:acp.imageData")))?;
    if bytes.len() > IMAGE_BYTES_MAX {
        return Err(RpcError::invalid_params(t!(
            "tui:acp.imageTooLarge",
            limit = IMAGE_BYTES_MAX / BYTES_PER_MIB
        )));
    }
    Ok(Image { mime, ext, bytes })
}

fn resource_text(resource: &EmbeddedResource) -> String {
    match resource {
        EmbeddedResource::Text { uri, text } => {
            let body = cut(text, RESOURCE_TEXT_MAX);
            let mut out = format!("{}\n{FENCE}\n{body}\n{FENCE}", local_or_uri(uri));
            if body.len() < text.len() {
                out.push('\n');
                let limit = RESOURCE_TEXT_MAX / BYTES_PER_KIB;
                out.push_str(&t!("tui:acp.resourceTruncated", limit = limit));
            }
            out
        }
        EmbeddedResource::Blob { uri, .. } => local_or_uri(uri),
    }
}

/// 截到 `max` 字节以内（落在字符边界上）。
pub fn cut(text: &str, max: usize) -> &str {
    if text.len() <= max {
        return text;
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// `file://` URI → 本机路径；别的 URI（或解不出来的）原样。
pub fn local_or_uri(uri: &str) -> String {
    file_path(uri).unwrap_or_else(|| uri.to_owned())
}

fn file_path(uri: &str) -> Option<String> {
    let rest = uri.strip_prefix(FILE_SCHEME)?;
    let rest = rest.strip_prefix(LOCAL_HOST).unwrap_or(rest);
    if !rest.starts_with('/') {
        return None;
    }
    let decoded = percent_decode(rest)?;
    #[cfg(windows)]
    let decoded = {
        // `/C:/a/b` → `C:\a\b`
        let bytes = decoded.as_bytes();
        let drive = bytes.len() > 2
            && bytes[0] == b'/'
            && bytes[1].is_ascii_alphabetic()
            && bytes[2] == b':';
        let trimmed = if drive {
            &decoded[1..]
        } else {
            decoded.as_str()
        };
        trimmed.replace('/', "\\")
    };
    Some(decoded)
}

fn percent_decode(text: &str) -> Option<String> {
    const RADIX: u32 = 16;
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hex = text.get(index + 1..index + 3)?;
            out.push(u8::from_str_radix(hex, RADIX).ok()?);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// 标准 base64（也认 URL 安全字母表），跳过空白，遇到 `=` 结束。坏字符回 `None`。
pub fn decode_base64(data: &str) -> Option<Vec<u8>> {
    const BITS_PER_CHAR: u32 = 6;
    const BITS_PER_BYTE: u32 = 8;
    const LOWER_OFFSET: u8 = 26;
    const DIGIT_OFFSET: u8 = 52;
    const PLUS: u8 = 62;
    const SLASH: u8 = 63;
    const BYTE_MASK: u32 = 0xFF;
    let mut out = Vec::with_capacity(data.len());
    let mut buffer: u32 = 0;
    let mut bits: u32 = 0;
    for byte in data.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + LOWER_OFFSET,
            b'0'..=b'9' => byte - b'0' + DIGIT_OFFSET,
            b'+' | b'-' => PLUS,
            b'/' | b'_' => SLASH,
            b'=' => break,
            b' ' | b'\n' | b'\r' | b'\t' => continue,
            _ => return None,
        };
        buffer = (buffer << BITS_PER_CHAR) | u32::from(value);
        bits += BITS_PER_CHAR;
        if bits >= BITS_PER_BYTE {
            bits -= BITS_PER_BYTE;
            out.push(u8::try_from((buffer >> bits) & BYTE_MASK).ok()?);
            buffer &= (1 << bits) - 1;
        }
    }
    Some(out)
}

#[cfg(test)]
#[path = "prompt_tests.rs"]
mod tests;
