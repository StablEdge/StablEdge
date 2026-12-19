use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::de::DeserializeOwned;
use serde::Serialize;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::Mutex;
use tokio::time::{timeout, Duration};

use crate::commands::error::SerializableError;
use crate::process::host_job::{spawn_adopted, KIND_OFFICE_WORKER};
use crate::runtime_bin;

use super::types::{codes, method};
use super::worker_codes::resolve_worker_error_code;

const OFFICE_WORKER_DIR: &str = "office-worker";
const OFFICE_WORKER_ENTRY: &str = "worker.mjs";
const OFFICE_WORKER_TIMEOUT_SECS: u64 = 30;

pub struct OfficeWorkerManager {
    resource_dir: PathBuf,
    seq: AtomicU64,
    process: Mutex<Option<OfficeWorkerProcess>>,
}

struct OfficeWorkerProcess {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

#[derive(Serialize)]
struct WorkerRequest<'a, T> {
    id: u64,
    method: &'a str,
    params: &'a T,
}

#[derive(serde::Deserialize)]
struct WorkerResponse<T> {
    id: u64,
    ok: bool,
    result: Option<T>,
    error: Option<String>,
    /// 结构化错误码（`worker-errors.mjs`），旧 worker 不带此字段。
    #[serde(default)]
    code: Option<String>,
}

impl OfficeWorkerManager {
    pub fn new(resource_dir: PathBuf) -> Self {
        Self {
            resource_dir,
            seq: AtomicU64::new(1),
            process: Mutex::new(None),
        }
    }

    pub async fn request<T, R>(
        &self,
        method: &'static str,
        params: &T,
    ) -> Result<R, SerializableError>
    where
        T: Serialize,
        R: DeserializeOwned,
    {
        let limit = Duration::from_secs(OFFICE_WORKER_TIMEOUT_SECS);
        self.request_with_timeout(method, params, limit).await
    }

    /// 同 `request`，超时按方法给（Excel 会话的 open / layout 要扫整张表，见 `xlsx_session.rs`）。
    pub async fn request_with_timeout<T, R>(
        &self,
        method: &'static str,
        params: &T,
        limit: Duration,
    ) -> Result<R, SerializableError>
    where
        T: Serialize,
        R: DeserializeOwned,
    {
        let id = self.seq.fetch_add(1, Ordering::Relaxed);
        let req = WorkerRequest { id, method, params };
        let body = serde_json::to_string(&req)
            .map_err(|e| SerializableError::new(codes::OFFICE_INVALID_PAYLOAD, e.to_string()))?;
        let mut guard = self.process.lock().await;
        let process = self.ensure_process(&mut guard).await?;
        let fut = async {
            process
                .stdin
                .write_all(body.as_bytes())
                .await
                .map_err(worker_io)?;
            process.stdin.write_all(b"\n").await.map_err(worker_io)?;
            process.stdin.flush().await.map_err(worker_io)?;
            let mut line = String::new();
            let n = process
                .stdout
                .read_line(&mut line)
                .await
                .map_err(worker_io)?;
            if n == 0 {
                return Err(SerializableError::unavailable(
                    codes::OFFICE_WORKER_UNAVAILABLE,
                    "office worker exited before responding",
                ));
            }
            parse_response::<R>(id, &line)
        };
        timeout(limit, fut).await.map_err(|_| {
            *guard = None;
            SerializableError::unavailable(
                codes::OFFICE_WORKER_UNAVAILABLE,
                format!(
                    "office worker {method} timed out after {}s",
                    limit.as_secs()
                ),
            )
        })?
    }

    pub async fn apply_change_set(
        &self,
        params: &super::types::PptxApplyChangeSetParams,
    ) -> Result<super::types::PptxApplyChangeSetResult, SerializableError> {
        self.request(method::PPTX_APPLY_CHANGE_SET, params).await
    }

    pub async fn create_blank(
        &self,
        params: &super::types::PptxCreateBlankParams,
    ) -> Result<super::types::PptxCreateBlankResult, SerializableError> {
        self.request(method::PPTX_CREATE_BLANK, params).await
    }

    pub async fn inspect(
        &self,
        params: &super::types::PptxInspectParams,
    ) -> Result<super::types::PptxInspectResult, SerializableError> {
        self.request(method::PPTX_INSPECT, params).await
    }

    pub async fn apply_docx_change_set(
        &self,
        params: &super::types::DocxApplyChangeSetParams,
    ) -> Result<super::types::DocxApplyChangeSetResult, SerializableError> {
        self.request(method::DOCX_APPLY_CHANGE_SET, params).await
    }

    pub async fn create_blank_docx(
        &self,
        params: &super::types::DocxCreateBlankParams,
    ) -> Result<super::types::DocxCreateBlankResult, SerializableError> {
        self.request(method::DOCX_CREATE_BLANK, params).await
    }

    pub async fn inspect_docx(
        &self,
        params: &super::types::DocxInspectParams,
    ) -> Result<super::types::DocxInspectResult, SerializableError> {
        self.request(method::DOCX_INSPECT, params).await
    }

    pub async fn apply_xlsx_change_set(
        &self,
        params: &super::types::XlsxApplyChangeSetParams,
    ) -> Result<super::types::XlsxApplyChangeSetResult, SerializableError> {
        self.request(method::XLSX_APPLY_CHANGE_SET, params).await
    }

    pub async fn inspect_xlsx(
        &self,
        params: &super::types::XlsxInspectParams,
    ) -> Result<super::types::XlsxInspectResult, SerializableError> {
        self.request(method::XLSX_INSPECT, params).await
    }

    async fn ensure_process<'a>(
        &self,
        slot: &'a mut Option<OfficeWorkerProcess>,
    ) -> Result<&'a mut OfficeWorkerProcess, SerializableError> {
        let restart = match slot.as_mut() {
            Some(process) => match process.child.try_wait() {
                Ok(Some(status)) => {
                    tracing::warn!("office worker exited before request: {status}");
                    true
                }
                Ok(None) => false,
                Err(e) => {
                    tracing::warn!("office worker status check failed: {e}");
                    true
                }
            },
            None => true,
        };
        if restart {
            *slot = Some(spawn_worker(&self.resource_dir)?);
        }
        slot.as_mut().ok_or_else(|| {
            SerializableError::unavailable(
                codes::OFFICE_WORKER_UNAVAILABLE,
                "office worker unavailable",
            )
        })
    }
}

fn parse_response<R: DeserializeOwned>(id: u64, line: &str) -> Result<R, SerializableError> {
    let resp: WorkerResponse<R> = serde_json::from_str(line)
        .map_err(|e| SerializableError::new(codes::OFFICE_WORKER_REQUEST_FAILED, e.to_string()))?;
    if resp.id != id {
        return Err(SerializableError::new(
            codes::OFFICE_WORKER_REQUEST_FAILED,
            format!(
                "office worker response id mismatch: expected {id}, got {}",
                resp.id
            ),
        ));
    }
    if resp.ok {
        resp.result.ok_or_else(|| {
            SerializableError::new(codes::OFFICE_WORKER_REQUEST_FAILED, "missing worker result")
        })
    } else {
        Err(SerializableError::new(
            resolve_worker_error_code(resp.code.as_deref()),
            resp.error
                .unwrap_or_else(|| "office worker request failed".to_string()),
        ))
    }
}

fn spawn_worker(resource_dir: &Path) -> Result<OfficeWorkerProcess, SerializableError> {
    let root = worker_root(resource_dir).ok_or_else(|| {
        SerializableError::unavailable(
            codes::OFFICE_WORKER_UNAVAILABLE,
            "office worker entry not found",
        )
    })?;
    let node = node_command(resource_dir);
    tracing::info!("starting office worker at {}", root.display());
    let mut cmd = Command::new(node);
    cmd.arg(OFFICE_WORKER_ENTRY)
        .current_dir(&root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    crate::process::no_window::apply_tokio(&mut cmd);
    let mut child = spawn_adopted(&mut cmd, KIND_OFFICE_WORKER).map_err(|e| {
        SerializableError::unavailable(codes::OFFICE_WORKER_UNAVAILABLE, e.to_string())
    })?;
    if let Some(stderr) = child.stderr.take() {
        crate::runtime::spawn_background(async move {
            let mut reader = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                tracing::warn!(target: "office_worker", "{line}");
            }
        });
    }
    let stdin = child.stdin.take().ok_or_else(|| {
        SerializableError::unavailable(
            codes::OFFICE_WORKER_UNAVAILABLE,
            "office worker stdin unavailable",
        )
    })?;
    let stdout = child.stdout.take().ok_or_else(|| {
        SerializableError::unavailable(
            codes::OFFICE_WORKER_UNAVAILABLE,
            "office worker stdout unavailable",
        )
    })?;
    Ok(OfficeWorkerProcess {
        child,
        stdin,
        stdout: BufReader::new(stdout),
    })
}

fn worker_root(resource_dir: &Path) -> Option<PathBuf> {
    let bundled = resource_dir
        .join(OFFICE_WORKER_DIR)
        .join(OFFICE_WORKER_ENTRY);
    if bundled.exists() {
        return bundled.parent().map(Path::to_path_buf);
    }
    let dev = std::env::current_exe()
        .ok()?
        .parent()?
        .join("..")
        .join("..")
        .join("..")
        .join(OFFICE_WORKER_DIR)
        .join(OFFICE_WORKER_ENTRY);
    dev.exists()
        .then(|| dev.parent().expect("worker parent").to_path_buf())
}

fn node_command(resource_dir: &Path) -> PathBuf {
    let bundled = runtime_bin::node_exe(resource_dir);
    if bundled.exists() {
        bundled
    } else {
        PathBuf::from("node")
    }
}

fn worker_io(e: std::io::Error) -> SerializableError {
    SerializableError::unavailable(codes::OFFICE_WORKER_UNAVAILABLE, e.to_string())
}

#[cfg(test)]
#[path = "manager_tests.rs"]
mod tests;
