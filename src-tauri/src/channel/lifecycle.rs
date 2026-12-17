//! Connector 子进程治理：启动/健康/停止，以及与 Connector 的双向帧通道。
//!
//! stdout 是**常驻多路复用流**：Connector 把 `status` / `inbound` / `attachment` / `ack` /
//! `state` 帧逐行写出，Host 用一个读取任务分发——`status` 就地更新生命周期状态，其余投给
//! `ChannelService` 的帧接收端。stdin 只走 `ConnectorControl`（start / health / stop /
//! attach / deliver / backfill，后两者见 [`control`]）。
//!
//! **为什么不开 loopback + session token**（对 `0.3.8-Connector-Sidecar决策.md` §4
//! 的修订）：stdin/stdout 已经是 Host 独占、随进程生死的私有通道，不需要监听
//! 端口，也就没有本机其它进程连上来的入口，比"再开一个带 token 的本地 HTTP
//! 服务"少一整类攻击面。provider secret 仍按原决策只在 `start` 帧里注入内存，
//! 不进 argv / env / 磁盘 / 日志。
use super::account_inbound::{self, apply_status};
use super::frame_reader::{read_frame_line, FrameLine, MAX_FRAME_LINE_BYTES};
use super::generated_control::{ConnectorControl, ConnectorControlAction};
use super::generated_frame::{ConnectorFrame, ConnectorFrameKind};
use super::generated_status::{ConnectorLifecycleState, ConnectorStatus};
use super::lifecycle_status::{
    self, as_object, frame_state, frame_state_value, lifecycle_state, status,
};
use super::spawn::{connector_command, pump_stderr, restrict_environment, stderr_stdio};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin};
use tokio::sync::{mpsc, Mutex};
use tokio::time::{timeout, Duration};

pub const CHANNEL_CONNECTOR_START_FAILED: &str = "CHANNEL_CONNECTOR_START_FAILED";
pub const CHANNEL_CONNECTOR_NOT_ENABLED: &str = "CHANNEL_CONNECTOR_NOT_ENABLED";
pub const CHANNEL_CONNECTOR_CRASHED: &str = "CHANNEL_CONNECTOR_CRASHED";
pub const CHANNEL_CONNECTOR_UNAVAILABLE: &str = "CHANNEL_CONNECTOR_UNAVAILABLE";
const READY_TIMEOUT: Duration = Duration::from_secs(5);
const STOP_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_RESTART_ATTEMPTS: i64 = 3;
#[path = "lifecycle/control.rs"]
mod control;

struct Runtime {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    status: ConnectorStatus,
}

pub struct ConnectorLifecycle {
    runtime: Arc<Mutex<Runtime>>,
    resource_dir: PathBuf,
    frames: mpsc::UnboundedSender<ConnectorFrame>,
}

impl ConnectorLifecycle {
    pub fn new(
        resource_dir: PathBuf,
        enabled: bool,
        frames: mpsc::UnboundedSender<ConnectorFrame>,
    ) -> Self {
        let state = if enabled {
            ConnectorLifecycleState::Stopped
        } else {
            ConnectorLifecycleState::Disabled
        };
        Self {
            runtime: Arc::new(Mutex::new(Runtime {
                child: None,
                stdin: None,
                status: status(state, 0, None, None, false),
            })),
            resource_dir,
            frames,
        }
    }

    pub async fn set_enabled(&self, enabled: bool) {
        if !enabled {
            let _ = self.stop().await;
        }
        let mut runtime = self.runtime.lock().await;
        runtime.status = status(
            if enabled {
                ConnectorLifecycleState::Stopped
            } else {
                ConnectorLifecycleState::Disabled
            },
            0,
            None,
            None,
            false,
        );
    }

    /// `start_payload` 承载账号与 provider secret：只在这一帧进入 Connector 内存。
    pub async fn start(
        &self,
        enabled: bool,
        start_payload: serde_json::Value,
    ) -> Result<ConnectorStatus, &'static str> {
        if !enabled {
            return Err(CHANNEL_CONNECTOR_NOT_ENABLED);
        }
        let mut runtime = self.runtime.lock().await;
        if runtime.child.is_some() {
            return Ok(runtime.status.clone());
        }
        account_inbound::reset();
        runtime.status = status(
            ConnectorLifecycleState::Starting,
            runtime.status.attempt + 1,
            None,
            None,
            true,
        );
        let mut command = connector_command(&self.resource_dir)?;
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(stderr_stdio())
            .kill_on_drop(true);
        restrict_environment(&mut command);
        crate::process::no_window::apply_tokio(&mut command);
        let mut child = command
            .spawn()
            .map_err(|_| CHANNEL_CONNECTOR_START_FAILED)?;
        crate::process::host_job::adopt_tokio(
            &child,
            crate::process::host_job::KIND_CHANNEL_CONNECTOR,
        );
        if let Some(stderr) = child.stderr.take() {
            crate::runtime::spawn_background(pump_stderr(stderr));
        }
        let pid = child.id().map(|value| value.to_string());
        let mut stdin = child.stdin.take().ok_or(CHANNEL_CONNECTOR_START_FAILED)?;
        write_control(
            &mut stdin,
            ConnectorControlAction::Start,
            as_object(start_payload),
        )
        .await
        .map_err(|_| CHANNEL_CONNECTOR_START_FAILED)?;
        let stdout = child.stdout.take().ok_or(CHANNEL_CONNECTOR_START_FAILED)?;
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        let bytes = timeout(READY_TIMEOUT, reader.read_line(&mut line))
            .await
            .map_err(|_| CHANNEL_CONNECTOR_START_FAILED)?
            .map_err(|_| CHANNEL_CONNECTOR_START_FAILED)?;
        if bytes == 0 || frame_state(&line).as_deref() != Some("healthy") {
            let _ = child.kill().await;
            runtime.status = crashed_status(runtime.status.attempt);
            return Err(CHANNEL_CONNECTOR_START_FAILED);
        }
        // attempt 记的是**连续**失败次数：连上了就归零，否则一台长期开着的机器攒够
        // 三次偶发掉线后会永久显示 failed，掩盖掉后面真正可重试的掉线。
        runtime.status = status(ConnectorLifecycleState::Healthy, 0, pid, None, false);
        runtime.child = Some(child);
        runtime.stdin = Some(stdin);
        // 就绪帧之后的 stdout 交给常驻任务：EOF 即视为 Connector 掉线，据此落
        // backoff/failed，不再等下一次 `health` 轮询才发现。
        crate::runtime::spawn_background(pump_frames(
            reader,
            self.runtime.clone(),
            self.frames.clone(),
        ));
        Ok(runtime.status.clone())
    }

    pub async fn health(&self) -> ConnectorStatus {
        let mut runtime = self.runtime.lock().await;
        if let Some(child) = runtime.child.as_mut() {
            if let Some(exit) = child.try_wait().ok().flatten() {
                // 退出码是"连接器为什么不在了"的唯一线索。不记它的话，UI 只剩一个
                // "等待重试"，而进程是自己退的、被信号杀的还是启动就失败完全无法区分。
                tracing::warn!(%exit, "connector process is gone");
                runtime.child = None;
                runtime.stdin = None;
                runtime.status = crashed_status(runtime.status.attempt);
            }
        }
        runtime.status.clone()
    }

    /// 先把附件的所有分块写进控制流，紧接着发那条引用它们的 `deliver`。
    ///
    /// **必须是同一次加锁。** 分成两次调用的话，中间能被另一次投递插进来，连接器就会先看到那
    /// 条 `deliver`、再看到剩下的块——它引用的字节还没到，投递直接以
    /// `CHANNEL_ATTACHMENT_MISSING` 失败。顺序是协议的一部分，所以由这一个方法保证，而不是
    /// 靠调用方按正确顺序调两次。
    pub async fn attach_and_deliver(
        &self,
        chunks: &[serde_json::Value],
        request: &serde_json::Value,
    ) -> Result<(), &'static str> {
        let mut runtime = self.runtime.lock().await;
        let stdin = runtime
            .stdin
            .as_mut()
            .ok_or(CHANNEL_CONNECTOR_UNAVAILABLE)?;
        for chunk in chunks {
            write_control(
                stdin,
                ConnectorControlAction::Attach,
                as_object(chunk.clone()),
            )
            .await
            .map_err(|_| CHANNEL_CONNECTOR_UNAVAILABLE)?;
        }
        write_control(
            stdin,
            ConnectorControlAction::Deliver,
            as_object(request.clone()),
        )
        .await
        .map_err(|_| CHANNEL_CONNECTOR_UNAVAILABLE)
    }

    pub async fn stop(&self) -> Result<ConnectorStatus, &'static str> {
        let mut runtime = self.runtime.lock().await;
        if let Some(mut child) = runtime.child.take() {
            if let Some(mut stdin) = runtime.stdin.take() {
                let _ = write_control(
                    &mut stdin,
                    ConnectorControlAction::Stop,
                    serde_json::Map::new(),
                )
                .await;
            }
            if timeout(STOP_TIMEOUT, child.wait()).await.is_err() {
                let _ = child.kill().await;
                let _ = child.wait().await;
            }
        }
        runtime.stdin = None;
        runtime.status = status(ConnectorLifecycleState::Stopped, 0, None, None, false);
        Ok(runtime.status.clone())
    }
}

/// 常驻分发：`status` 就地更新状态，`inbound` / `ack` 投给上层；EOF 落 crash。
async fn pump_frames(
    mut reader: impl AsyncBufRead + Unpin,
    runtime: Arc<Mutex<Runtime>>,
    frames: mpsc::UnboundedSender<ConnectorFrame>,
) {
    let mut buffer = Vec::new();
    let reason = loop {
        match read_frame_line(&mut reader, &mut buffer, MAX_FRAME_LINE_BYTES).await {
            Ok(FrameLine::Eof) => break "stdout closed",
            Ok(FrameLine::Oversized) => {
                // 一行超过上限只丢这一行：附件分块本来就大，但没有上限的话一条不带换行的
                // 长流能把宿主内存吃光。
                tracing::warn!("connector frame line exceeded the size cap; dropped");
                continue;
            }
            Err(error) => {
                // 读侧一断，下面就会把子进程回收掉，所以这里必须留下原因——否则
                // 表现为"连接器无声无息地不在了"。
                tracing::warn!(%error, "connector stdout read failed");
                break "stdout read error";
            }
            Ok(FrameLine::Line) => {}
        }
        // 按字节读、再有损解码：一行坏字节只该丢掉这一行。若按 UTF-8 严格读整条流，
        // 任何编码异常都会以 io::Error 冒出来，被当成管道断开，把一个还活着的连接器
        // 连带回收——曾经就是这样，进程在收到第一条中文消息的瞬间被杀掉。
        let line = String::from_utf8_lossy(&buffer);
        let Ok(frame) = serde_json::from_str::<ConnectorFrame>(line.trim()) else {
            continue;
        };
        if frame.validate().is_err() {
            continue;
        }
        match frame.kind {
            ConnectorFrameKind::Status => {
                // 进程还活着但 provider 连不上时 Connector 会报 degraded；不落状态的话
                // 设置页会一直显示"运行中"，用户看不出是自己 token 失效了。
                let Some(state) = frame_state_value(&frame.payload).and_then(lifecycle_state)
                else {
                    continue;
                };
                // 带 account_id 的帧先按账号记账（Q148），见 account_inbound::apply_status。
                apply_status(&mut runtime.lock().await.status, &frame.payload, state);
            }
            ConnectorFrameKind::Inbound
            | ConnectorFrameKind::Ack
            | ConnectorFrameKind::Attachment
            | ConnectorFrameKind::State
            | ConnectorFrameKind::Backfill => {
                if frames.send(frame).is_err() {
                    break "frame receiver closed";
                }
            }
        }
    };
    let mut guard = runtime.lock().await;
    if guard.child.is_some() {
        // `child` 一旦 drop，`kill_on_drop` 就会真的杀掉进程：所以这一行同时是
        // "连接器掉线了"和"是 Host 收的尾"两件事的唯一记录。
        tracing::warn!(reason, "connector frame pump ended; reclaiming the process");
        guard.child = None;
        guard.stdin = None;
        guard.status = crashed_status(guard.status.attempt);
    }
}

async fn write_control(
    stdin: &mut ChildStdin,
    action: ConnectorControlAction,
    payload: serde_json::Map<String, serde_json::Value>,
) -> std::io::Result<()> {
    let control = ConnectorControl {
        schema_version: 1,
        action,
        payload: serde_json::Value::Object(payload),
    };
    let mut line = serde_json::to_vec(&control)?;
    line.push(b'\n');
    stdin.write_all(&line).await?;
    stdin.flush().await
}

fn crashed_status(attempt: i64) -> ConnectorStatus {
    lifecycle_status::crashed_status(attempt, MAX_RESTART_ATTEMPTS, CHANNEL_CONNECTOR_CRASHED)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crash_state_uses_bounded_backoff() {
        let first = crashed_status(1);
        assert_eq!(first.state, ConnectorLifecycleState::Backoff);
        assert!(first.retryable);
        let terminal = crashed_status(MAX_RESTART_ATTEMPTS);
        assert_eq!(terminal.state, ConnectorLifecycleState::Failed);
        assert!(!terminal.retryable);
    }

    #[tokio::test]
    async fn a_healthy_start_clears_the_failure_counter() {
        let (frames, _receiver) = mpsc::unbounded_channel();
        let lifecycle = ConnectorLifecycle::new(PathBuf::from("."), true, frames);
        {
            let mut runtime = lifecycle.runtime.lock().await;
            runtime.status = crashed_status(MAX_RESTART_ATTEMPTS);
            assert_eq!(runtime.status.state, ConnectorLifecycleState::Failed);
            // 模拟一次成功连上（start 的成功分支只改状态，不需要真起进程）。
            runtime.status = status(ConnectorLifecycleState::Healthy, 0, None, None, false);
        }
        let recovered = crashed_status(lifecycle.health().await.attempt);
        // 归零之后再掉线要回到可重试的 backoff，而不是继续停在 failed。
        assert_eq!(recovered.state, ConnectorLifecycleState::Backoff);
        assert!(recovered.retryable);
    }

    #[tokio::test]
    async fn one_undecodable_line_costs_that_line_and_not_the_connector() {
        let (sender, mut receiver) = mpsc::unbounded_channel();
        let runtime = Arc::new(Mutex::new(Runtime {
            child: None,
            stdin: None,
            status: status(ConnectorLifecycleState::Healthy, 0, None, None, false),
        }));
        // 第一行是 cp936 的"你好"：Windows 上 Python 用系统编码写 stdout 时的真实形状。
        let mut stream = b"{\"schema_version\":1,\"kind\":\"inbound\",\"payload\":{\"text\":\"\xc4\xe3\xba\xc3\"}}\n".to_vec();
        stream.extend_from_slice(
            br#"{"schema_version":1,"kind":"ack","payload":{"delivery_id":"d-1"}}"#,
        );
        stream.push(b'\n');
        pump_frames(BufReader::new(&stream[..]), runtime, sender).await;

        // 坏行本身怎么处理都行，但它后面的帧必须照常抵达——否则一条中文消息就等于掉线。
        let kinds: Vec<_> = std::iter::from_fn(|| receiver.try_recv().ok())
            .map(|frame| frame.kind)
            .collect();
        assert!(kinds.contains(&ConnectorFrameKind::Ack), "got {kinds:?}");
    }

    #[test]
    fn control_frames_serialize_as_one_line_json() {
        let control = ConnectorControl {
            schema_version: 1,
            action: ConnectorControlAction::Deliver,
            payload: serde_json::json!({"delivery_id": "d-1"}),
        };
        let encoded = serde_json::to_string(&control).expect("encode");
        assert!(!encoded.contains('\n'));
        assert!(encoded.contains("\"action\":\"deliver\""));
    }
}
