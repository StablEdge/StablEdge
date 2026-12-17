//! 受校验的文件读写与目录列举（大小 / 行数 / 条目数上限、编码与二进制识别）。

use super::*;

mod atomic;
mod text;
use text::*;

impl FileSecurityGuard {
    #[cfg(test)]
    pub async fn read_file_with_encoding(
        &self,
        path: &str,
        encoding: Option<&str>,
        thread_id: Option<&str>,
    ) -> Result<String, SecurityError> {
        Ok(self
            .read_file_range_with_encoding(
                path,
                encoding,
                thread_id,
                FileReadRangeOptions {
                    offset: 0,
                    limit: None,
                    max_bytes: FILE_READ_RANGE_MAX_BYTES,
                    bounded: false,
                },
            )
            .await?
            .content)
    }

    pub async fn read_file_range_with_encoding(
        &self,
        path: &str,
        encoding: Option<&str>,
        thread_id: Option<&str>,
        options: FileReadRangeOptions,
    ) -> Result<FileReadResult, SecurityError> {
        let FileReadRangeOptions {
            offset,
            limit,
            max_bytes,
            bounded,
        } = options;
        let resolved = self.validate_read_path_for_thread(path, thread_id)?;
        if !resolved.exists() {
            return Err(SecurityError::PathNotFound(path.to_string()));
        }
        self.terminal_log_policy()
            .ensure_visible(&resolved, path)
            .await?;

        if let Some(hint) = binary_file_hint(&resolved) {
            let returned_lines = hint.split('\n').count();
            return Ok(FileReadResult {
                content: hint,
                start_line: 0,
                returned_lines,
                truncated: false,
                next_offset: None,
            });
        }

        let metadata = tokio::fs::metadata(&resolved)
            .await
            .map_err(SecurityError::Io)?;
        let requested_limit = limit
            .filter(|value| *value > 0)
            .map(|value| value.min(FILE_READ_MAX_LINES));
        let range_requested = bounded || offset > 0 || requested_limit.is_some();
        if !range_requested && metadata.len() > FILE_READ_MAX_BYTES {
            return Err(SecurityError::Validation(format!(
                "FILE_TOO_LARGE: file is {} bytes, maximum full read is {} bytes; use offset/limit or grep",
                metadata.len(),
                FILE_READ_MAX_BYTES
            )));
        }

        let max_bytes = max_bytes.clamp(1, FILE_READ_RANGE_MAX_BYTES);
        let (mut raw, has_start, truncated, byte_truncated) = if range_requested {
            read_bounded_line_range(
                &resolved,
                offset,
                requested_limit,
                max_bytes,
                metadata.len(),
            )
            .await?
        } else {
            (
                tokio::fs::read(&resolved)
                    .await
                    .map_err(SecurityError::Io)?,
                true,
                false,
                false,
            )
        };

        if looks_like_binary(&raw) {
            let content = format!(
                "[二进制文件，无法作为文本读取]\n\
                 文件: {}\n\
                 大小: {} bytes\n\
                 请使用 shell_execute 运行 Python 配合专用库处理此文件（如 pdfplumber、python-docx、openpyxl 等）。",
                path,
                metadata.len()
            );
            let returned_lines = content.split('\n').count();
            return Ok(FileReadResult {
                content,
                start_line: 0,
                returned_lines,
                truncated: false,
                next_offset: None,
            });
        }

        if byte_truncated
            && encoding
                .map(|value| {
                    value.eq_ignore_ascii_case("utf-8") || value.eq_ignore_ascii_case("utf8")
                })
                .unwrap_or(true)
        {
            trim_incomplete_utf8_tail(&mut raw);
        }

        let content = if let Some(enc) = encoding {
            decode_bytes(&raw, enc)?
        } else {
            match String::from_utf8(raw) {
                Ok(s) => s,
                Err(error) => {
                    let raw = error.into_bytes();
                    let (decoded, _, had_errors) = encoding_rs::GBK.decode(&raw);
                    if !had_errors {
                        decoded.into_owned()
                    } else {
                        String::from_utf8_lossy(&raw).into_owned()
                    }
                }
            }
        };
        let returned_lines = if has_start {
            content.split('\n').count()
        } else {
            0
        };
        let next_offset = if truncated && !byte_truncated && returned_lines > 0 {
            Some(offset.saturating_add(returned_lines))
        } else {
            None
        };
        Ok(FileReadResult {
            content: terminal_log::redact_terminal_log(&resolved, content),
            start_line: offset,
            returned_lines,
            truncated,
            next_offset,
        })
    }

    /// 安全检查通过后写入字节。
    ///
    /// 只留字节这一个口径：`/secure/file/write` 的 `content`（文本）与
    /// `content_base64`（技能附带文件复制，见 `skill(action='copy_file')`）在路由层
    /// 就归一成字节。脚本、图片、Office 模板不都是 UTF-8，若按文本落盘会被编码毁掉；
    /// 而两条通道共用同一套路径裁决，所以字节通道不放宽任何可写范围。
    ///
    /// 落盘走 [`atomic::write_atomically`]：只校验目标路径，临时文件由宿主在目标同目录生成。
    pub async fn write_file_bytes(
        &self,
        path: &str,
        content: &[u8],
        thread_id: Option<&str>,
    ) -> Result<PathBuf, SecurityError> {
        let resolved = self.validate_write_target(path, thread_id)?;
        if let Some(parent) = resolved.parent() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(SecurityError::Io)?;
        }
        let (target, bytes) = (resolved.clone(), content.to_vec());
        tokio::task::spawn_blocking(move || atomic::write_atomically(&target, &bytes))
            .await
            .map_err(|error| SecurityError::Io(std::io::Error::other(error)))?
            .map_err(SecurityError::Io)?;
        Ok(resolved)
    }

    #[cfg(test)]
    pub async fn list_dir(
        &self,
        path: &str,
        recursive: bool,
        thread_id: Option<&str>,
    ) -> Result<Vec<FileEntry>, SecurityError> {
        Ok(self
            .list_dir_bounded(
                path,
                recursive,
                thread_id,
                FILE_LIST_MAX_DEPTH,
                FILE_LIST_MAX_ENTRIES,
            )
            .await?
            .entries)
    }

    pub async fn list_dir_bounded(
        &self,
        path: &str,
        recursive: bool,
        thread_id: Option<&str>,
        max_depth: usize,
        max_entries: usize,
    ) -> Result<FileListResult, SecurityError> {
        let resolved = self.validate_read_path_for_thread(path, thread_id)?;
        if !resolved.exists() || !resolved.is_dir() {
            return Err(SecurityError::PathNotFound(path.to_string()));
        }
        let max_depth = max_depth.min(FILE_LIST_MAX_DEPTH);
        let max_entries = max_entries.clamp(1, FILE_LIST_MAX_ENTRIES);
        let mut entries = Vec::new();
        let mut directories = VecDeque::from([(resolved.clone(), 0_usize)]);
        let mut truncated = false;
        let log_policy = self.terminal_log_policy();

        while let Some((dir, depth)) = directories.pop_front() {
            let mut read_dir = tokio::fs::read_dir(&dir).await.map_err(SecurityError::Io)?;
            while let Some(entry) = read_dir.next_entry().await.map_err(SecurityError::Io)? {
                let file_name = entry.file_name();
                if Self::is_private_data_component(&file_name) {
                    continue;
                }
                if entries.len() >= max_entries {
                    truncated = true;
                    break;
                }

                let file_type = entry.file_type().await.map_err(SecurityError::Io)?;
                let metadata = entry.metadata().await.map_err(SecurityError::Io)?;
                let entry_path = entry.path();
                if !log_policy.is_visible(&entry_path).await {
                    continue;
                }
                let rel_path = entry_path
                    .strip_prefix(&resolved)
                    .unwrap_or(&entry_path)
                    .to_string_lossy()
                    .to_string();
                let is_dir = file_type.is_dir();

                entries.push(FileEntry {
                    path: rel_path,
                    is_dir,
                    size: metadata.len(),
                });

                if recursive && is_dir {
                    if depth < max_depth {
                        directories.push_back((entry_path, depth + 1));
                    } else {
                        truncated = true;
                    }
                }
            }
            if truncated && entries.len() >= max_entries {
                break;
            }
        }

        Ok(FileListResult { entries, truncated })
    }
}
