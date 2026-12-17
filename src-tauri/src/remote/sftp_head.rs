//! SFTP 有界读取：只取远端文件开头若干字节（`fs_read_text_head` 远程分支）。
//!
//! 与 [`super::sftp::read_bytes`] 分开：那边整读并受 `SFTP_READ_MAX_BYTES` 拒绝，
//! 这里永不整读，超长文件也只拉 `max` 字节。

use super::error::RemoteError;
use super::sftp::op_err;
use russh_sftp::client::SftpSession;

/// 读远端文件前 `max` 字节，返回 `(bytes, total_size)`；`total_size` 取自 stat。
pub async fn read_head(
    sftp: &SftpSession,
    path: &str,
    max: u64,
) -> Result<(Vec<u8>, u64), RemoteError> {
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

    let meta = sftp
        .metadata(path)
        .await
        .map_err(|e| op_err("read_head.stat", e))?;
    let total_size = meta.size.unwrap_or(0);
    // 同 `read_bytes`：必须显式 shutdown 关 handle，不能依赖 Drop 的 close_nowait。
    let file = sftp
        .open(path)
        .await
        .map_err(|e| op_err("read_head.open", e))?;
    let mut buf = Vec::with_capacity(usize::try_from(total_size.min(max)).unwrap_or(0));
    let mut limited = file.take(max);
    let read_result = limited.read_to_end(&mut buf).await;
    let mut file = limited.into_inner();
    let close_result = file.shutdown().await;
    read_result.map_err(|e| op_err("read_head", e))?;
    close_result.map_err(|e| op_err("read_head.close", e))?;
    Ok((buf, total_size))
}
