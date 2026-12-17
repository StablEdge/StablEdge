//! 管道上的一次 lease 会话：读请求 → 核对调用方 → 装过滤 → 回 `Ready` → 等释放帧。
//!
//! 协议版本不一致时一律回显式的 `UNSUPPORTED_PROTOCOL` 错误帧（v1 助手是直接断开），
//! 让以后更新的宿主能分辨「助手过旧」与「助手不可用」。
#![cfg_attr(not(windows), allow(dead_code, unused_imports))]

use crate::{engine, write_status, AcquireLease, HelperError, HelperRequest, LeaseStatus};
use crate::{read_wire_request, PROTOCOL_VERSION};
use std::io::BufRead;

/// 校验失败也先回错误帧再断开：宿主据此提示修复，而不是只看到管道关闭。
fn validate_or_report(request: &AcquireLease, stream: &std::fs::File) -> Result<(), HelperError> {
    request.validate().inspect_err(|error| {
        let _ = write_status(stream, &LeaseStatus::from_error(error));
    })
}

fn hold_lease(request: &AcquireLease, stream: std::fs::File) -> Result<(), HelperError> {
    let lease = match engine::NetworkLease::new(
        &request.appcontainer_name,
        &request.appcontainer_sid,
        request.proxy_port,
    ) {
        Ok(lease) => lease,
        Err(error) => {
            let _ = write_status(&stream, &LeaseStatus::from_error(&error));
            return Err(error);
        }
    };
    write_status(
        &stream,
        &LeaseStatus::Ready {
            protocol_version: PROTOCOL_VERSION,
        },
    )?;
    let mut reader = std::io::BufReader::new(stream);
    let mut release = Vec::new();
    let _ = reader.read_until(b'\n', &mut release);
    validate_release(&release, request.caller_pid)?;
    drop(lease);
    Ok(())
}

#[cfg(windows)]
pub fn serve_foreground(stream: std::fs::File) -> Result<(), HelperError> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::Pipes::GetNamedPipeServerProcessId;

    let wire = read_wire_request(std::io::BufReader::new(stream.try_clone()?))?;
    let HelperRequest::AcquireLease(request) = wire else {
        return Err(HelperError::InvalidRequest);
    };
    let mut server_pid = 0;
    let ok = unsafe { GetNamedPipeServerProcessId(stream.as_raw_handle().cast(), &mut server_pid) };
    if ok == 0 || server_pid != request.caller_pid {
        return Err(HelperError::InvalidRequest);
    }
    validate_or_report(&request, &stream)?;
    hold_lease(&request, stream)
}

#[cfg(windows)]
pub fn serve_service(
    stream: std::fs::File,
    authorize: impl FnOnce(u32) -> bool,
) -> Result<(), HelperError> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::Pipes::GetNamedPipeClientProcessId;

    let wire = read_wire_request(std::io::BufReader::new(stream.try_clone()?))?;
    let caller_pid = match &wire {
        HelperRequest::AcquireLease(request) => request.caller_pid,
        HelperRequest::Health { caller_pid, .. } => *caller_pid,
        HelperRequest::ReleaseLease { .. } => return Err(HelperError::InvalidRequest),
    };
    let mut client_pid = 0;
    let ok = unsafe { GetNamedPipeClientProcessId(stream.as_raw_handle().cast(), &mut client_pid) };
    if ok == 0 || client_pid != caller_pid || !authorize(client_pid) {
        return Err(HelperError::InvalidRequest);
    }
    let request = match wire {
        HelperRequest::Health {
            protocol_version, ..
        } => return write_status(&stream, &health_status(protocol_version)),
        HelperRequest::AcquireLease(request) => request,
        HelperRequest::ReleaseLease { .. } => return Err(HelperError::InvalidRequest),
    };
    validate_or_report(&request, &stream)?;
    hold_lease(&request, stream)
}

fn health_status(protocol_version: u32) -> LeaseStatus {
    if protocol_version == PROTOCOL_VERSION {
        LeaseStatus::Healthy {
            protocol_version: PROTOCOL_VERSION,
        }
    } else {
        LeaseStatus::from_error(&HelperError::UnsupportedProtocol)
    }
}

pub(crate) fn validate_release(frame: &[u8], caller_pid: u32) -> Result<(), HelperError> {
    if frame.is_empty() {
        return Ok(());
    }
    match serde_json::from_slice::<HelperRequest>(frame)? {
        HelperRequest::ReleaseLease {
            protocol_version: PROTOCOL_VERSION,
            caller_pid: release_pid,
        } if release_pid == caller_pid => Ok(()),
        _ => Err(HelperError::InvalidRequest),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{CODE_UNSUPPORTED_PROTOCOL, LEGACY_PROTOCOL_VERSION};

    #[test]
    fn health_with_another_protocol_version_gets_an_explicit_error_frame() {
        assert_eq!(
            health_status(PROTOCOL_VERSION),
            LeaseStatus::Healthy {
                protocol_version: PROTOCOL_VERSION
            }
        );
        match health_status(LEGACY_PROTOCOL_VERSION) {
            LeaseStatus::Error { code, .. } => assert_eq!(code, CODE_UNSUPPORTED_PROTOCOL),
            other => panic!("unexpected status {other:?}"),
        }
    }

    #[test]
    fn release_from_a_legacy_host_is_rejected() {
        let mut release = serde_json::to_vec(&HelperRequest::ReleaseLease {
            protocol_version: LEGACY_PROTOCOL_VERSION,
            caller_pid: 17,
        })
        .unwrap();
        release.push(b'\n');
        assert!(validate_release(&release, 17).is_err());
    }
}
