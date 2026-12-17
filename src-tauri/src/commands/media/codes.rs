//! 媒体另存 / 写图命令的错误码与上限。
//!
//! 与前端 `src/platform/errorCodes.ts` 的同名常量一一对齐，登记见 `docs/error-codes.md` §12.1。
//! 另存副本用的几项两种宿主都编（终端桥也用），只有写图用的只在图形版编。

/// 源文件不存在、不是文件，或文件网关拒绝读取。
pub const MEDIA_SAVE_SOURCE_DENIED: &str = "MEDIA_SAVE_SOURCE_DENIED";
/// 目标路径不可用：是目录、父目录不存在，或落在应用数据 / 安装目录里。
pub const MEDIA_SAVE_DEST_DENIED: &str = "MEDIA_SAVE_DEST_DENIED";
/// 目标就是源文件本身（只另存、不覆盖原图）。
pub const MEDIA_SAVE_SAME_PATH: &str = "MEDIA_SAVE_SAME_PATH";
/// 写入的图片超过 [`MEDIA_WRITE_IMAGE_MAX_BYTES`]。
#[cfg(feature = "gui")]
pub const MEDIA_WRITE_TOO_LARGE: &str = "MEDIA_WRITE_TOO_LARGE";
/// 写入的数据不是 PNG / JPEG（魔数不符）或 base64 解不开。
#[cfg(feature = "gui")]
pub const MEDIA_WRITE_INVALID_IMAGE: &str = "MEDIA_WRITE_INVALID_IMAGE";
/// 目标路径、对话 ID、原图路径都没给。
#[cfg(feature = "gui")]
pub const MEDIA_WRITE_NO_TARGET: &str = "MEDIA_WRITE_NO_TARGET";
/// 复制 / 写入时的 IO 失败。
pub const MEDIA_OP_FAILED: &str = "MEDIA_OP_FAILED";

/// 命令名（日志 / 错误前缀与账号写保护用），入口与业务实现共用。
pub const OP_SAVE_COPY: &str = "media_save_copy";
#[cfg(feature = "gui")]
pub const OP_WRITE_IMAGE: &str = "media_write_image";

/// `media_write_image` 解码后的字节上限。
#[cfg(feature = "gui")]
pub const MEDIA_WRITE_IMAGE_MAX_BYTES: usize = 50 * 1024 * 1024;
/// PNG 文件头魔数。
#[cfg(feature = "gui")]
pub const PNG_MAGIC: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
/// JPEG 文件头（SOI + 段标记前缀）；「转为 JPG」写出的就是它。
#[cfg(feature = "gui")]
pub const JPEG_MAGIC: [u8; 3] = [0xFF, 0xD8, 0xFF];
/// 文件名缺扩展名时按实际格式补上的扩展名。
#[cfg(feature = "gui")]
pub const PNG_EXTENSION: &str = "png";
#[cfg(feature = "gui")]
pub const JPG_EXTENSION: &str = "jpg";
/// JPEG 的另一种常见扩展名：已带它时不再补 `.jpg`。
#[cfg(feature = "gui")]
pub const JPEG_EXTENSION: &str = "jpeg";
/// 写到原图同目录时，重名递增序号的上限（`名 (1).png` … `名 (N).png`）。
#[cfg(feature = "gui")]
pub const MEDIA_SIBLING_MAX_SUFFIX: u32 = 9999;
/// base64 每 4 个字符对应 3 个字节；解码前先按长度粗判，免得超大入参先分配内存。
#[cfg(feature = "gui")]
pub const BASE64_CHARS_PER_GROUP: usize = 4;
#[cfg(feature = "gui")]
pub const BASE64_BYTES_PER_GROUP: usize = 3;
