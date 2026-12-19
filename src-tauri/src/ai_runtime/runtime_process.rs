use std::process::Stdio;
use std::sync::Arc;

use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

use super::progress::InstallLog;
use crate::process::host_job::{spawn_adopted, KIND_AI_RUNTIME};

/// 无换行输出的暂存上限。tqdm 之类的进度条只写 `\r` 不写 `\n`，不能让它把
/// 内存越积越大；超限就整段落日志。
const CARRY_MAX: usize = 8 * 1024;

pub(super) fn spawn_logged(
    command: &mut Command,
    log: Arc<Mutex<InstallLog>>,
) -> Result<Child, String> {
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = spawn_adopted(command, KIND_AI_RUNTIME)
        .map_err(|error| format!("AI_RUNTIME_START_FAILED:{error}"))?;
    if let Some(stdout) = child.stdout.take() {
        pipe_lines(stdout, "companion:stdout", log.clone());
    }
    if let Some(stderr) = child.stderr.take() {
        pipe_lines(stderr, "companion:stderr", log);
    }
    Ok(child)
}

/// 把子进程输出逐行送进日志，**按字节读、按需有损解码**。
///
/// 不能用 `lines()`：它要求每行是合法 UTF-8，一段坏字节就让读取循环退出并关闭
/// 管道读端——Windows 上子进程随后再写 stderr 会得到 `EINVAL`，一次正常推理就
/// 死在第三方库的进度条上。宿主的义务是容忍子进程的任意输出直到 EOF。
fn pipe_lines<R>(reader: R, label: &'static str, log: Arc<Mutex<InstallLog>>)
where
    R: AsyncRead + Unpin + Send + 'static,
{
    tokio::spawn(async move {
        let mut reader = reader;
        let mut chunk = [0u8; 4 * 1024];
        let mut carry: Vec<u8> = Vec::new();
        loop {
            let count = match reader.read(&mut chunk).await {
                Ok(0) | Err(_) => break,
                Ok(count) => count,
            };
            carry.extend_from_slice(&chunk[..count]);
            // `\r` 也当行分隔符：进度条按 `\r` 原地刷新，不切开会攒成超长行。
            while let Some(position) = carry.iter().position(|byte| matches!(byte, b'\n' | b'\r')) {
                let line: Vec<u8> = carry.drain(..=position).collect();
                push_lossy(&log, label, &line).await;
            }
            if carry.len() > CARRY_MAX {
                let pending = std::mem::take(&mut carry);
                push_lossy(&log, label, &pending).await;
            }
        }
        let pending = std::mem::take(&mut carry);
        push_lossy(&log, label, &pending).await;
    });
}

async fn push_lossy(log: &Mutex<InstallLog>, label: &str, bytes: &[u8]) {
    let text = String::from_utf8_lossy(bytes);
    let text = text.trim_end();
    if !text.is_empty() {
        log.lock().await.push(label, text);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Linux 上常驻的推理进程要自立进程组，宿主崩溃时它再起的进程才会被一起带走。
    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn logged_process_runs_in_its_own_process_group() {
        let log = Arc::new(Mutex::new(InstallLog::new(
            tempfile::tempdir().unwrap().path().join("test.log"),
        )));
        let mut command = Command::new("sleep");
        command.arg("30").kill_on_drop(true);
        let mut child = spawn_logged(&mut command, log).expect("spawn");
        let pid = child.id().expect("pid");
        assert!(crate::process::host_job::group_probe::pid_leads_group(pid));
        child.kill().await.expect("kill");
    }

    /// 坏 UTF-8 与 `\r` 进度条都不能让读取循环提前退出（那会关闭管道读端）。
    #[tokio::test]
    async fn reader_survives_invalid_utf8_and_carriage_returns() {
        // 临时目录要活到测试结束：当场 drop 会先删目录，日志写入时再把它建回来，留下残留。
        let dir = tempfile::tempdir().unwrap();
        let log = Arc::new(Mutex::new(InstallLog::new(dir.path().join("test.log"))));
        let (mut writer, reader) = tokio::io::duplex(256);
        pipe_lines(reader, "companion:stderr", log.clone());

        use tokio::io::AsyncWriteExt;
        writer.write_all(b"ok line\n").await.unwrap();
        writer.write_all(b"bad \xff\xfe bytes\n").await.unwrap();
        writer.write_all(b"25%\r50%\r100%\n").await.unwrap();
        writer.write_all(b"after progress\n").await.unwrap();
        drop(writer);
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;

        let lines = log.lock().await.tail(16);
        let text = lines.join("\n");
        assert!(text.contains("ok line"));
        assert!(text.contains("bytes"), "坏字节应有损解码而不是中断读取");
        // 连续进度行会被 InstallLog 折叠保留最新一条，因此只断言末条。
        assert!(text.contains("100%"), "\\r 分段应作为进度行进日志");
        assert!(text.contains("after progress"), "坏字节之后必须还在读");
    }
}
