//! 联网助手服务管道：连接、收发一帧、健康探测（含 v1 老服务识别）。
//!
//! v1 服务对协议版本不符的请求不回帧、直接断开，所以「v2 问不出结果」时要按 v1 再问一次：
//! v1 回 `Healthy` 就说明装的是老助手，需要提权修复。

use super::trust::verify_service_process;
use super::{start_service, HANDSHAKE_TIMEOUT, MAX_STATUS_BYTES};
use crate::security::sandbox::{NetworkServiceHealth, SandboxError};
use stabledge_wfp_helper::{
    HelperRequest, LeaseStatus, CODE_UNSUPPORTED_PROTOCOL, LEGACY_PROTOCOL_VERSION,
    PROTOCOL_VERSION,
};
use std::io::{BufRead, Read as _, Write};

const PIPE_RETRY_INTERVAL: std::time::Duration = std::time::Duration::from_millis(50);
const FRAME_END: u8 = b'\n';

pub(super) fn open_service_pipe() -> Result<std::fs::File, SandboxError> {
    let deadline = std::time::Instant::now() + HANDSHAKE_TIMEOUT;
    let stream = loop {
        match std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(stabledge_wfp_helper::service::PIPE_NAME)
        {
            Ok(stream) => break stream,
            Err(_) if std::time::Instant::now() < deadline => {
                std::thread::sleep(PIPE_RETRY_INTERVAL)
            }
            Err(_) => return Err(SandboxError::Unavailable),
        }
    };
    verify_service_process(&stream)?;
    Ok(stream)
}

pub(super) fn write_frame(
    stream: &mut std::fs::File,
    request: &HelperRequest,
) -> Result<(), SandboxError> {
    serde_json::to_writer(&mut *stream, request).map_err(|_| SandboxError::Setup)?;
    stream
        .write_all(&[FRAME_END])
        .map_err(|_| SandboxError::Unavailable)?;
    stream.flush().map_err(|_| SandboxError::Unavailable)
}

/// 读一帧状态；对端没回帧就断开（或帧不可解析）时返回 `None`。
pub(super) fn read_status_frame(stream: &std::fs::File) -> Option<LeaseStatus> {
    let mut frame = Vec::new();
    std::io::BufReader::new(stream.try_clone().ok()?)
        .take((MAX_STATUS_BYTES + 1) as u64)
        .read_until(FRAME_END, &mut frame)
        .ok()?;
    serde_json::from_slice(&frame).ok()
}

/// 助手明确表示协议版本和本宿主不一致（v2 起的助手会回显式错误帧或报自己的版本）。
pub(super) fn is_version_mismatch(status: &LeaseStatus) -> bool {
    match status {
        LeaseStatus::Healthy { protocol_version } | LeaseStatus::Ready { protocol_version } => {
            *protocol_version != PROTOCOL_VERSION
        }
        LeaseStatus::Error { code, .. } => code == CODE_UNSUPPORTED_PROTOCOL,
    }
}

fn query_health(protocol_version: u32) -> Option<LeaseStatus> {
    let mut stream = open_service_pipe().ok()?;
    let request = HelperRequest::Health {
        protocol_version,
        caller_pid: std::process::id(),
    };
    write_frame(&mut stream, &request).ok()?;
    read_status_frame(&stream)
}

/// 用上一版协议再问一次健康状态，识别不回帧的 v1 老服务。
pub(super) fn legacy_probe() -> NetworkServiceHealth {
    match query_health(LEGACY_PROTOCOL_VERSION) {
        Some(LeaseStatus::Healthy { .. }) => NetworkServiceHealth::Outdated,
        _ => NetworkServiceHealth::Unavailable,
    }
}

pub(super) fn service_health_blocking() -> NetworkServiceHealth {
    if start_service().is_err() {
        return NetworkServiceHealth::Unavailable;
    }
    match query_health(PROTOCOL_VERSION) {
        Some(LeaseStatus::Healthy { protocol_version }) if protocol_version == PROTOCOL_VERSION => {
            NetworkServiceHealth::Ready
        }
        Some(status) if is_version_mismatch(&status) => NetworkServiceHealth::Outdated,
        _ => legacy_probe(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_unsupported_protocol_and_foreign_versions_count_as_outdated() {
        let unsupported = LeaseStatus::Error {
            code: CODE_UNSUPPORTED_PROTOCOL.into(),
            stage: None,
            os_code: None,
        };
        assert!(is_version_mismatch(&unsupported));
        assert!(is_version_mismatch(&LeaseStatus::Healthy {
            protocol_version: LEGACY_PROTOCOL_VERSION
        }));
        assert!(!is_version_mismatch(&LeaseStatus::Ready {
            protocol_version: PROTOCOL_VERSION
        }));
        let wfp_failure = LeaseStatus::Error {
            code: "WFP_SETUP_FAILED".into(),
            stage: Some("filter_add".into()),
            os_code: Some(5),
        };
        assert!(!is_version_mismatch(&wfp_failure));
    }
}
