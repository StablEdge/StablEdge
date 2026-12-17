mod engine;
mod ledger;
mod serve;
#[cfg(windows)]
pub mod service;

use serde::{Deserialize, Serialize};
use std::io::{BufRead, Write};

#[cfg(windows)]
pub use serve::{serve_foreground, serve_service};

/// v2：版本不一致时回显式 `UNSUPPORTED_PROTOCOL` 错误帧（v1 是直接断开）。升版后宿主遇到
/// 老服务会拿不到 lease，设置页显示「助手版本过旧」引导提权修复（见 `sandbox/NOTES.md`）。
pub const PROTOCOL_VERSION: u32 = 2;
/// 上一版协议。宿主用它探测 v1 老服务：v1 对版本不符的请求不回帧，只能按它的版本再问一次。
pub const LEGACY_PROTOCOL_VERSION: u32 = 1;
pub const CODE_UNSUPPORTED_PROTOCOL: &str = "UNSUPPORTED_PROTOCOL";
pub const PROFILE_PREFIX: &str = "S-1-15-2-";
pub const PROFILE_NAME_PREFIX: &str = "stabledge.skill-script.";
const MAX_FRAME_BYTES: usize = 4096;

#[derive(Debug, thiserror::Error)]
pub enum HelperError {
    #[error("invalid request")]
    InvalidRequest,
    #[error("unsupported protocol")]
    UnsupportedProtocol,
    #[error("I/O failure")]
    Io(#[from] std::io::Error),
    #[error("serialization failure")]
    Json(#[from] serde_json::Error),
    #[error("WFP setup failed at {stage}: {code}")]
    Wfp { stage: &'static str, code: u32 },
    #[error("loopback setup failed")]
    Loopback,
    #[error("service operation failed")]
    Service,
}

impl HelperError {
    pub fn stable_code(&self) -> &'static str {
        match self {
            Self::InvalidRequest => "INVALID_REQUEST",
            Self::UnsupportedProtocol => CODE_UNSUPPORTED_PROTOCOL,
            Self::Io(_) => "IO_FAILED",
            Self::Json(_) => "INVALID_FRAME",
            Self::Wfp { .. } => "WFP_SETUP_FAILED",
            Self::Loopback => "LOOPBACK_SETUP_FAILED",
            Self::Service => "SERVICE_FAILED",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AcquireLease {
    pub protocol_version: u32,
    pub appcontainer_name: String,
    pub appcontainer_sid: String,
    pub proxy_port: u16,
    pub caller_pid: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "operation", content = "payload", rename_all = "snake_case")]
pub enum HelperRequest {
    AcquireLease(AcquireLease),
    ReleaseLease {
        protocol_version: u32,
        caller_pid: u32,
    },
    Health {
        protocol_version: u32,
        caller_pid: u32,
    },
}

impl AcquireLease {
    pub fn validate(&self) -> Result<(), HelperError> {
        if self.protocol_version != PROTOCOL_VERSION {
            return Err(HelperError::UnsupportedProtocol);
        }
        if self.proxy_port == 0
            || self.caller_pid == 0
            || !valid_profile_name(&self.appcontainer_name)
            || !valid_appcontainer_sid(&self.appcontainer_sid)
        {
            return Err(HelperError::InvalidRequest);
        }
        let derived = rappct::derive_sid_from_name(&self.appcontainer_name)
            .map_err(|_| HelperError::InvalidRequest)?;
        if derived.as_string() != self.appcontainer_sid {
            return Err(HelperError::InvalidRequest);
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum LeaseStatus {
    Healthy {
        protocol_version: u32,
    },
    Ready {
        protocol_version: u32,
    },
    Error {
        code: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        stage: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        os_code: Option<u32>,
    },
}

impl LeaseStatus {
    pub(crate) fn from_error(error: &HelperError) -> Self {
        let (stage, os_code) = match error {
            HelperError::Wfp { stage, code } => (Some((*stage).into()), Some(*code)),
            _ => (None, None),
        };
        Self::Error {
            code: error.stable_code().into(),
            stage,
            os_code,
        }
    }
}

pub fn valid_appcontainer_sid(value: &str) -> bool {
    value.len() <= 192
        && value.strip_prefix(PROFILE_PREFIX).is_some_and(|suffix| {
            !suffix.is_empty()
                && suffix
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || byte == b'-')
        })
}

pub fn valid_profile_name(value: &str) -> bool {
    value
        .strip_prefix(PROFILE_NAME_PREFIX)
        .is_some_and(|suffix| {
            suffix.len() == 32 && suffix.bytes().all(|byte| byte.is_ascii_hexdigit())
        })
}

pub fn read_request(reader: impl BufRead) -> Result<AcquireLease, HelperError> {
    match read_wire_request(reader)? {
        HelperRequest::AcquireLease(request) => {
            request.validate()?;
            Ok(request)
        }
        _ => Err(HelperError::InvalidRequest),
    }
}

pub fn read_wire_request(reader: impl BufRead) -> Result<HelperRequest, HelperError> {
    let mut frame = reader.take((MAX_FRAME_BYTES + 1) as u64);
    let mut bytes = Vec::new();
    frame.read_until(b'\n', &mut bytes)?;
    if bytes.is_empty() || bytes.len() > MAX_FRAME_BYTES {
        return Err(HelperError::InvalidRequest);
    }
    Ok(serde_json::from_slice::<HelperRequest>(&bytes)?)
}

pub fn write_status(mut writer: impl Write, status: &LeaseStatus) -> Result<(), HelperError> {
    serde_json::to_writer(&mut writer, status)?;
    writer.write_all(b"\n")?;
    writer.flush()?;
    Ok(())
}

pub fn hold_foreground_lease(
    request: &AcquireLease,
    disconnect: impl std::io::Read,
) -> Result<(), HelperError> {
    request.validate()?;
    let _lease = engine::NetworkLease::new(
        &request.appcontainer_name,
        &request.appcontainer_sid,
        request.proxy_port,
    )?;
    let mut disconnect = std::io::BufReader::new(disconnect);
    let mut sink = Vec::new();
    let _ = disconnect.read_until(b'\n', &mut sink);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::serve::validate_release;
    use std::io::Cursor;

    #[test]
    fn protocol_rejects_non_appcontainer_sid() {
        let request = AcquireLease {
            protocol_version: PROTOCOL_VERSION,
            appcontainer_name: "stabledge.skill-script.00000000000000000000000000000000".into(),
            appcontainer_sid: "S-1-5-18".into(),
            proxy_port: 443,
            caller_pid: 1,
        };
        assert!(matches!(
            request.validate(),
            Err(HelperError::InvalidRequest)
        ));
    }

    #[test]
    fn protocol_round_trips_bounded_frame() {
        let name = "stabledge.skill-script.00000000000000000000000000000000";
        let sid = rappct::derive_sid_from_name(name).unwrap();
        let raw = serde_json::to_vec(&HelperRequest::AcquireLease(AcquireLease {
            protocol_version: PROTOCOL_VERSION,
            appcontainer_name: name.into(),
            appcontainer_sid: sid.as_string().into(),
            proxy_port: 41234,
            caller_pid: 9,
        }))
        .unwrap();
        let raw = [raw, b"\n".to_vec()].concat();
        let request = read_request(Cursor::new(raw)).unwrap();
        assert_eq!(request.proxy_port, 41234);
    }

    #[test]
    fn legacy_v1_lease_request_is_an_unsupported_protocol() {
        let name = "stabledge.skill-script.00000000000000000000000000000000";
        let sid = rappct::derive_sid_from_name(name).unwrap();
        let request = AcquireLease {
            protocol_version: LEGACY_PROTOCOL_VERSION,
            appcontainer_name: name.into(),
            appcontainer_sid: sid.as_string().into(),
            proxy_port: 41234,
            caller_pid: 9,
        };
        assert_ne!(LEGACY_PROTOCOL_VERSION, PROTOCOL_VERSION);
        let error = request.validate().unwrap_err();
        assert_eq!(error.stable_code(), CODE_UNSUPPORTED_PROTOCOL);
    }

    #[test]
    fn protocol_accepts_health_and_validates_release_identity() {
        let health = HelperRequest::Health {
            protocol_version: PROTOCOL_VERSION,
            caller_pid: 17,
        };
        let wire = serde_json::to_vec(&health).unwrap();
        assert_eq!(read_wire_request(Cursor::new(wire)).unwrap(), health);

        let mut release = serde_json::to_vec(&HelperRequest::ReleaseLease {
            protocol_version: PROTOCOL_VERSION,
            caller_pid: 17,
        })
        .unwrap();
        release.push(b'\n');
        assert!(validate_release(&release, 17).is_ok());
        assert!(validate_release(&release, 18).is_err());
    }
}
