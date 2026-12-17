//! SSH exec 通道一次性命令执行 + 远端 OS 探测。
//!
//! agent `shell_execute`（oneshot）在远程工作区分流到 [`run`]：开一条
//! session channel、`exec` 请求执行命令、收集 stdout/stderr 与 exit status。
//! [`detect_os`] 用同一机制跑 `uname -s`，结果由 [`super::connection`] 缓存，
//! 供安全网关 `/secure/config/scope` 告知 sidecar 远端系统类型。

use super::codes;
use super::connection::RemoteSession;
use super::constants::{EXEC_OUTPUT_MAX_BYTES, OS_PROBE_TIMEOUT_SECS};
use super::error::RemoteError;
use russh::ChannelMsg;

/// 远端 OS 探测命令（POSIX；Windows OpenSSH 无 uname，失败归入 unknown）。
const OS_PROBE_COMMAND: &str = "uname -s";

/// OS 探测失败（非 POSIX 服务器 / 探测超时）时的占位值。
pub const REMOTE_OS_UNKNOWN: &str = "unknown";

/// 一次 exec 的完整输出。
pub struct ExecOutput {
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub exit_code: i32,
}

/// POSIX 单引号转义：`'` → `'\''`，整体包一层单引号。
pub fn quote_posix(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// 组装「先 cd 到远端工作目录再执行」的命令串。
///
/// `cd` 失败即退出（127），不让命令在错误目录下执行。
pub fn wrap_with_cwd(cwd: &str, command: &str) -> String {
    format!("cd {} || exit 127; {}", quote_posix(cwd), command)
}

/// 在远端执行一条命令并等待其结束（不含超时；调用方用 `tokio::time::timeout`
/// 包裹，超时后 drop future 即关闭 channel）。
///
/// stdout / stderr 各自最多收集 [`EXEC_OUTPUT_MAX_BYTES`] 字节，超出丢弃
/// （上层还有更小的展示截断，此处仅防 OOM）。
pub async fn run(session: &RemoteSession, command: &str) -> Result<ExecOutput, RemoteError> {
    let mut channel = session.open_channel().await?;
    channel
        .exec(true, command)
        .await
        .map_err(|e| RemoteError::transient(codes::SSH_DISCONNECTED, format!("exec: {e}")))?;

    let mut stdout: Vec<u8> = Vec::new();
    let mut stderr: Vec<u8> = Vec::new();
    let mut exit_code: i32 = -1;
    while let Some(msg) = channel.wait().await {
        match msg {
            ChannelMsg::Data { data } => append_capped(&mut stdout, &data),
            ChannelMsg::ExtendedData { data, .. } => append_capped(&mut stderr, &data),
            ChannelMsg::ExitStatus { exit_status } => exit_code = exit_status as i32,
            _ => {}
        }
    }
    Ok(ExecOutput {
        stdout,
        stderr,
        exit_code,
    })
}

/// 探测远端 OS：`uname -s` 的首行（如 `Linux` / `Darwin`）。
/// 失败 / 超时 / 非零退出一律返回 [`REMOTE_OS_UNKNOWN`]，不阻断连接。
pub async fn detect_os(session: &RemoteSession) -> String {
    let probe = tokio::time::timeout(
        std::time::Duration::from_secs(OS_PROBE_TIMEOUT_SECS),
        run(session, OS_PROBE_COMMAND),
    )
    .await;
    match probe {
        Ok(Ok(out)) if out.exit_code == 0 => {
            let text = String::from_utf8_lossy(&out.stdout);
            let first = text.lines().next().unwrap_or("").trim();
            if first.is_empty() {
                REMOTE_OS_UNKNOWN.to_string()
            } else {
                first.to_string()
            }
        }
        _ => REMOTE_OS_UNKNOWN.to_string(),
    }
}

fn append_capped(buf: &mut Vec<u8>, data: &[u8]) {
    let remaining = EXEC_OUTPUT_MAX_BYTES.saturating_sub(buf.len());
    buf.extend_from_slice(&data[..data.len().min(remaining)]);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quote_posix_escapes_single_quotes() {
        assert_eq!(quote_posix("/srv/proj"), "'/srv/proj'");
        assert_eq!(quote_posix("a'b"), r"'a'\''b'");
    }

    #[test]
    fn wrap_with_cwd_prefixes_cd_guard() {
        assert_eq!(
            wrap_with_cwd("/srv/my proj", "ls -la"),
            "cd '/srv/my proj' || exit 127; ls -la"
        );
    }

    #[test]
    fn append_capped_respects_limit() {
        let mut buf = vec![0u8; EXEC_OUTPUT_MAX_BYTES - 2];
        append_capped(&mut buf, &[1, 2, 3, 4]);
        assert_eq!(buf.len(), EXEC_OUTPUT_MAX_BYTES);
    }
}
