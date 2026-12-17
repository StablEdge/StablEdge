//! 前端代发入参校验：方法白名单、路径（含宿主专用路由拦截）、上传文件名与目录、转发头。

use super::host_only;
use crate::commands::agent::constants::sidecar_codes;
use crate::commands::error::{CommandResult, SerializableError};

const SIDECAR_PROXY_METHOD_GET: &str = "GET";
const SIDECAR_PROXY_METHOD_POST: &str = "POST";
const SIDECAR_PROXY_METHOD_PUT: &str = "PUT";
const SIDECAR_PROXY_METHOD_DELETE: &str = "DELETE";
const SIDECAR_PROXY_METHOD_PATCH: &str = "PATCH";
const SIDECAR_PROXY_API_PREFIX: &str = "/api/v1/";
pub(super) const HEADER_CONTENT_TYPE: &str = "content-type";
const HEADER_ACCEPT: &str = "accept";

pub(super) fn parse_sidecar_proxy_method(method: &str) -> CommandResult<reqwest::Method> {
    match method.to_ascii_uppercase().as_str() {
        SIDECAR_PROXY_METHOD_GET => Ok(reqwest::Method::GET),
        SIDECAR_PROXY_METHOD_POST => Ok(reqwest::Method::POST),
        SIDECAR_PROXY_METHOD_PUT => Ok(reqwest::Method::PUT),
        SIDECAR_PROXY_METHOD_DELETE => Ok(reqwest::Method::DELETE),
        SIDECAR_PROXY_METHOD_PATCH => Ok(reqwest::Method::PATCH),
        other => Err(SerializableError::new(
            sidecar_codes::OP_FAILED,
            format!("sidecar_proxy.method_not_allowed: {other}"),
        )),
    }
}

pub(super) fn validate_sidecar_proxy_path(path: &str) -> CommandResult<()> {
    let invalid = !path.starts_with(SIDECAR_PROXY_API_PREFIX)
        || path.contains("://")
        || path.contains('\\')
        || path.contains('\r')
        || path.contains('\n');
    if invalid {
        return Err(SerializableError::new(
            sidecar_codes::OP_FAILED,
            "sidecar_proxy.invalid_path",
        ));
    }
    if host_only::is_host_only(path) {
        return Err(SerializableError::new(
            sidecar_codes::OP_FAILED,
            "sidecar_proxy.host_only_path",
        ));
    }
    Ok(())
}

pub(super) fn validate_filename(filename: &str) -> CommandResult<()> {
    let invalid = filename.trim().is_empty()
        || filename.contains('/')
        || filename.contains('\\')
        || filename.contains('\r')
        || filename.contains('\n');
    if invalid {
        return Err(SerializableError::new(
            sidecar_codes::OP_FAILED,
            "sidecar_proxy.invalid_filename",
        ));
    }
    Ok(())
}

pub(super) fn validate_kb_upload_path(path: &str) -> CommandResult<()> {
    let invalid =
        path.contains("://") || path.contains('\\') || path.contains('\r') || path.contains('\n');
    if invalid {
        return Err(SerializableError::new(
            sidecar_codes::OP_FAILED,
            "sidecar_proxy.invalid_upload_path",
        ));
    }
    Ok(())
}

pub(super) fn normalize_forwarded_header(
    name: &str,
    value: &str,
) -> Option<(&'static str, String)> {
    let normalized = name.trim().to_ascii_lowercase();
    let value = value.trim();
    if value.is_empty() || value.contains('\r') || value.contains('\n') {
        return None;
    }

    match normalized.as_str() {
        HEADER_CONTENT_TYPE => Some((HEADER_CONTENT_TYPE, value.to_string())),
        HEADER_ACCEPT => Some((HEADER_ACCEPT, value.to_string())),
        _ => None,
    }
}
