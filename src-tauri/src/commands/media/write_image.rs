//! `media_write_image` 的业务实现：把 PNG / JPEG 写到用户选的路径、原图同目录（转格式），
//! 或写进对话附件目录。

use std::path::{Path, PathBuf};

use base64::Engine;

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::file_manager::chat_attachment::store_in_bytes;
use crate::security::path_norm::external_string;
use crate::security::subagent_report::validate_id;

use super::codes::{
    BASE64_BYTES_PER_GROUP, BASE64_CHARS_PER_GROUP, JPEG_EXTENSION, JPEG_MAGIC, JPG_EXTENSION,
    MEDIA_OP_FAILED, MEDIA_WRITE_IMAGE_MAX_BYTES, MEDIA_WRITE_INVALID_IMAGE, MEDIA_WRITE_NO_TARGET,
    MEDIA_WRITE_TOO_LARGE, OP_WRITE_IMAGE as OP, PNG_EXTENSION, PNG_MAGIC,
};
use super::paths::check_dest;
use super::sibling::write_beside;

/// 前端偶尔会把整段 data URL 传进来，先剥掉这个头。
const DATA_URL_BASE64_MARKER: &str = ";base64,";

/// 写到哪里：用户选的路径、原图同目录，或某个对话的附件目录（路径由宿主解析）。
pub enum WriteTarget<'a> {
    Dest {
        dest: &'a Path,
        source: Option<&'a Path>,
    },
    /// 「转为 PNG / JPG」：写到 `source` 所在目录，重名加序号（见 [`write_beside`]）。
    Beside { source: &'a Path },
    Thread {
        conversations_dir: &'a Path,
        thread_id: &'a str,
    },
}

fn err(code: &str, detail: impl std::fmt::Display) -> SerializableError {
    SerializableError::new(code, format!("{OP}: {detail}"))
}

/// 接受写入的图片格式（按魔数判定，不信文件名）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageFormat {
    Png,
    Jpeg,
}

impl ImageFormat {
    fn sniff(bytes: &[u8]) -> Option<Self> {
        if bytes.starts_with(&PNG_MAGIC) {
            Some(Self::Png)
        } else if bytes.starts_with(&JPEG_MAGIC) {
            Some(Self::Jpeg)
        } else {
            None
        }
    }

    /// 这种格式认可的扩展名；第一个是补扩展名时用的。
    fn extensions(self) -> &'static [&'static str] {
        match self {
            Self::Png => &[PNG_EXTENSION],
            Self::Jpeg => &[JPG_EXTENSION, JPEG_EXTENSION],
        }
    }
}

/// 解码并校验：先按 base64 长度粗判上限，再解码、复核大小、按魔数判定 PNG / JPEG。
pub fn decode_image(base64_png: &str) -> CommandResult<(Vec<u8>, ImageFormat)> {
    let payload = base64_png
        .split_once(DATA_URL_BASE64_MARKER)
        .map_or(base64_png, |(_, rest)| rest)
        .trim();
    let estimated = payload.len() / BASE64_CHARS_PER_GROUP * BASE64_BYTES_PER_GROUP;
    if estimated > MEDIA_WRITE_IMAGE_MAX_BYTES + BASE64_BYTES_PER_GROUP {
        return Err(err(MEDIA_WRITE_TOO_LARGE, "图片过大"));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(payload)
        .map_err(|e| err(MEDIA_WRITE_INVALID_IMAGE, format!("base64: {e}")))?;
    if bytes.len() > MEDIA_WRITE_IMAGE_MAX_BYTES {
        return Err(err(MEDIA_WRITE_TOO_LARGE, "图片过大"));
    }
    let format = ImageFormat::sniff(&bytes)
        .ok_or_else(|| err(MEDIA_WRITE_INVALID_IMAGE, "只接受 PNG / JPEG 图片"))?;
    Ok((bytes, format))
}

/// 文件名按实际格式补扩展名（`store_in_bytes` 按扩展名推断 MIME）；已带对应扩展名时原样返回。
pub fn file_name_for(file_name: &str, format: ImageFormat) -> String {
    let lower = file_name.to_lowercase();
    let extensions = format.extensions();
    if extensions
        .iter()
        .any(|ext| lower.ends_with(&format!(".{ext}")))
    {
        file_name.to_string()
    } else {
        format!("{file_name}.{}", extensions[0])
    }
}

/// 写入并返回最终路径（外部格式）。
pub async fn write_image(
    base64_png: &str,
    target: WriteTarget<'_>,
    file_name: &str,
    protected_roots: &[PathBuf],
) -> CommandResult<String> {
    let (bytes, format) = decode_image(base64_png)?;
    let name = file_name_for(file_name, format);
    match target {
        WriteTarget::Dest { dest, source } => {
            let resolved = check_dest(OP, dest, source, protected_roots)?;
            tokio::fs::write(&resolved, &bytes)
                .await
                .map_err(|e| err(MEDIA_OP_FAILED, format!("write: {e}")))?;
            Ok(external_string(&resolved))
        }
        WriteTarget::Beside { source } => {
            let written = write_beside(OP, source, &name, &bytes, protected_roots).await?;
            Ok(external_string(&written))
        }
        WriteTarget::Thread {
            conversations_dir,
            thread_id,
        } => {
            validate_id("thread_id", thread_id)
                .map_err(|e| SerializableError::validation(format!("{OP}: {e}")))?;
            let record = store_in_bytes(conversations_dir, thread_id, &bytes, &name, OP)?;
            Ok(record.stored_path)
        }
    }
}

/// 按入参挑目标：给了 `dest` 写到用户路径，否则写到 `thread_id` 的附件目录；
/// 两者都没给、只给了 `source` 时写到原图同目录（来源须由调用方先过文件网关读校验）。
pub fn pick_target<'a>(
    dest: Option<&'a Path>,
    source: Option<&'a Path>,
    thread_id: Option<&'a str>,
    conversations_dir: &'a Path,
) -> CommandResult<WriteTarget<'a>> {
    match (dest, thread_id, source) {
        (Some(dest), _, _) => Ok(WriteTarget::Dest { dest, source }),
        (None, Some(thread_id), _) => Ok(WriteTarget::Thread {
            conversations_dir,
            thread_id,
        }),
        (None, None, Some(source)) => Ok(WriteTarget::Beside { source }),
        (None, None, None) => Err(err(MEDIA_WRITE_NO_TARGET, "缺少目标路径、对话或原图")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::media::codes::{MEDIA_SAVE_DEST_DENIED, MEDIA_SAVE_SAME_PATH};

    fn png_b64(extra: &[u8]) -> String {
        let mut bytes = PNG_MAGIC.to_vec();
        bytes.extend_from_slice(extra);
        base64::engine::general_purpose::STANDARD.encode(bytes)
    }

    fn jpeg_b64(extra: &[u8]) -> String {
        let mut bytes = JPEG_MAGIC.to_vec();
        bytes.extend_from_slice(extra);
        base64::engine::general_purpose::STANDARD.encode(bytes)
    }

    #[test]
    fn decode_accepts_png_and_data_url_prefix() {
        assert_eq!(decode_image(&png_b64(b"rest")).unwrap().1, ImageFormat::Png);
        let data_url = format!("data:image/png;base64,{}", png_b64(b"x"));
        assert!(decode_image(&data_url).is_ok());
    }

    #[test]
    fn decode_accepts_jpeg() {
        let (bytes, format) = decode_image(&jpeg_b64(&[0xE0])).unwrap();
        assert_eq!(format, ImageFormat::Jpeg);
        assert!(bytes.starts_with(&JPEG_MAGIC));
    }

    #[test]
    fn decode_rejects_other_formats_and_bad_base64() {
        let gif = base64::engine::general_purpose::STANDARD.encode(b"GIF89a");
        assert_eq!(
            decode_image(&gif).unwrap_err().code,
            MEDIA_WRITE_INVALID_IMAGE
        );
        assert_eq!(
            decode_image("@@@").unwrap_err().code,
            MEDIA_WRITE_INVALID_IMAGE
        );
    }

    #[test]
    fn file_name_follows_the_actual_format() {
        assert_eq!(file_name_for("a.png", ImageFormat::Png), "a.png");
        assert_eq!(file_name_for("shot", ImageFormat::Png), "shot.png");
        assert_eq!(file_name_for("a.JPEG", ImageFormat::Jpeg), "a.JPEG");
        assert_eq!(file_name_for("a.jpg", ImageFormat::Jpeg), "a.jpg");
        assert_eq!(file_name_for("a.png", ImageFormat::Jpeg), "a.png.jpg");
    }

    #[test]
    fn decode_rejects_oversized_payload_before_decoding() {
        let chars =
            (MEDIA_WRITE_IMAGE_MAX_BYTES / BASE64_BYTES_PER_GROUP + 2) * BASE64_CHARS_PER_GROUP;
        let huge = "A".repeat(chars);
        assert_eq!(decode_image(&huge).unwrap_err().code, MEDIA_WRITE_TOO_LARGE);
    }

    #[test]
    fn pick_target_requires_dest_or_thread() {
        let dir = tempfile::tempdir().unwrap();
        let picked = pick_target(None, None, None, dir.path());
        assert_eq!(picked.err().unwrap().code, MEDIA_WRITE_NO_TARGET);
    }

    #[tokio::test]
    async fn writes_to_dest_and_refuses_source_or_protected() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("a.png");
        std::fs::write(&src, b"orig").unwrap();
        let dest = dir.path().join("a-edit.png");
        let target = WriteTarget::Dest {
            dest: &dest,
            source: Some(&src),
        };
        write_image(&png_b64(b"new"), target, "a-edit.png", &[])
            .await
            .unwrap();
        assert!(std::fs::read(&dest).unwrap().starts_with(&PNG_MAGIC));

        let same = WriteTarget::Dest {
            dest: &src,
            source: Some(&src),
        };
        let e = write_image(&png_b64(b"new"), same, "a.png", &[])
            .await
            .unwrap_err();
        assert_eq!(e.code, MEDIA_SAVE_SAME_PATH);
        assert_eq!(std::fs::read(&src).unwrap(), b"orig");

        let protected = vec![dir.path().to_path_buf()];
        let other = dir.path().join("b.png");
        let target = WriteTarget::Dest {
            dest: &other,
            source: None,
        };
        let e = write_image(&png_b64(b"new"), target, "b.png", &protected)
            .await
            .unwrap_err();
        assert_eq!(e.code, MEDIA_SAVE_DEST_DENIED);
    }

    #[tokio::test]
    async fn source_only_writes_jpeg_beside_the_source() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("a.svg");
        std::fs::write(&src, b"<svg/>").unwrap();
        let target = pick_target(None, Some(&src), None, dir.path()).unwrap();
        let path = write_image(&jpeg_b64(b"x"), target, "a", &[])
            .await
            .unwrap();
        assert!(path.to_lowercase().ends_with("a.jpg"));
        assert!(std::fs::read(&path).unwrap().starts_with(&JPEG_MAGIC));
        assert_eq!(std::fs::read(&src).unwrap(), b"<svg/>");
    }

    #[tokio::test]
    async fn writes_into_thread_attachment_dir() {
        let dir = tempfile::tempdir().unwrap();
        let target = WriteTarget::Thread {
            conversations_dir: dir.path(),
            thread_id: "t1",
        };
        let path = write_image(&png_b64(b"x"), target, "shot", &[])
            .await
            .unwrap();
        assert!(path.to_lowercase().ends_with(".png"));
        assert!(Path::new(&path).is_file());

        let bad = WriteTarget::Thread {
            conversations_dir: dir.path(),
            thread_id: "../x",
        };
        assert!(write_image(&png_b64(b"x"), bad, "shot.png", &[])
            .await
            .is_err());
    }
}
