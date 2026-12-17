//! 更新亮点图片的受限宿主下载入口。
//!
//! WebView CSP 不允许任意远程图片；本命令仅从编译期白名单 OSS 主机下载，
//! 逐跳校验 HTTPS、主机和公网 DNS，限制 MIME、体积与超时后返回 data URL。

use base64::{engine::general_purpose::STANDARD, Engine as _};
use futures_util::StreamExt;
use serde::Serialize;
use specta::Type;

use crate::commands::error::{CommandResult, SerializableError};
use crate::security::outbound_url::{resolve_public_addresses, validate_https_url};

const ERROR_CODE: &str = "UPDATE_RELEASE_IMAGE_FAILED";
const TRUSTED_HOSTS_RAW: &str = env!("STABLEDGE_RELEASE_IMAGE_HOSTS");
const MAX_IMAGE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_REDIRECTS: usize = 3;
const REQUEST_TIMEOUT_SECS: u64 = 15;
const CONNECT_TIMEOUT_SECS: u64 = 8;

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseImageData {
    pub data_url: String,
    pub mime: String,
    pub bytes: u64,
    pub source_host: String,
}

#[derive(Default)]
struct FetchDiagnostics {
    original_host: String,
    request_host: String,
    status: Option<u16>,
    mime: Option<String>,
    bytes: u64,
}

#[tauri::command]
#[specta::specta]
pub async fn update_release_image_data_url(url: String) -> CommandResult<ReleaseImageData> {
    let mut diagnostics = FetchDiagnostics {
        original_host: host_for_log(&url),
        ..Default::default()
    };
    let mut current =
        validate_trusted_url(&url).map_err(|reason| fetch_error(&diagnostics, reason, false))?;
    diagnostics.original_host = current.host_str().unwrap_or("<invalid>").to_owned();

    for redirect_count in 0..=MAX_REDIRECTS {
        diagnostics.status = None;
        diagnostics.mime = None;
        diagnostics.bytes = 0;
        let (host, addresses) = resolve_public_addresses(&current)
            .await
            .map_err(|_| fetch_error(&diagnostics, "host did not resolve to public IPs", false))?;
        diagnostics.request_host = host.clone();
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .resolve_to_addrs(&host, &addresses)
            .connect_timeout(std::time::Duration::from_secs(CONNECT_TIMEOUT_SECS))
            .timeout(std::time::Duration::from_secs(REQUEST_TIMEOUT_SECS))
            .build()
            .map_err(|_| fetch_error(&diagnostics, "HTTP client initialization failed", true))?;
        let response = client
            .get(current.clone())
            .send()
            .await
            .map_err(|_| fetch_error(&diagnostics, "request failed or timed out", true))?;
        diagnostics.status = Some(response.status().as_u16());

        if response.status().is_redirection() {
            if redirect_count == MAX_REDIRECTS {
                return Err(fetch_error(&diagnostics, "redirect limit exceeded", false));
            }
            let location = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|value| value.to_str().ok())
                .ok_or_else(|| fetch_error(&diagnostics, "redirect location is invalid", false))?;
            let next = current
                .join(location)
                .map_err(|_| fetch_error(&diagnostics, "redirect URL is invalid", false))?;
            current = validate_trusted_url(next.as_str())
                .map_err(|reason| fetch_error(&diagnostics, reason, false))?;
            continue;
        }

        if !response.status().is_success() {
            return Err(fetch_error(
                &diagnostics,
                "image server returned a non-success status",
                response.status().is_server_error(),
            ));
        }

        let reported_mime = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .map(normalize_reported_mime)
            .unwrap_or_else(|| "missing".to_owned());
        diagnostics.mime = Some(reported_mime.clone());
        let mime = normalize_image_mime(&reported_mime).ok_or_else(|| {
            fetch_error(
                &diagnostics,
                "response Content-Type is not an allowed image MIME",
                false,
            )
        })?;
        if response
            .content_length()
            .is_some_and(|bytes| bytes > MAX_IMAGE_BYTES)
        {
            diagnostics.bytes = response.content_length().unwrap_or_default();
            return Err(fetch_error(
                &diagnostics,
                "image exceeds the maximum size",
                false,
            ));
        }

        let mut bytes = Vec::new();
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk =
                chunk.map_err(|_| fetch_error(&diagnostics, "response body read failed", true))?;
            diagnostics.bytes = diagnostics.bytes.saturating_add(chunk.len() as u64);
            if diagnostics.bytes > MAX_IMAGE_BYTES {
                return Err(fetch_error(
                    &diagnostics,
                    "image exceeds the maximum size",
                    false,
                ));
            }
            bytes.extend_from_slice(&chunk);
        }
        if bytes.is_empty() {
            return Err(fetch_error(&diagnostics, "image response was empty", true));
        }
        if !matches_image_signature(mime, &bytes) {
            return Err(fetch_error(
                &diagnostics,
                "response body does not match the declared image MIME",
                false,
            ));
        }

        tracing::info!(
            original_host = %diagnostics.original_host,
            request_host = %diagnostics.request_host,
            status = diagnostics.status,
            mime = %mime,
            bytes = diagnostics.bytes,
            "release image loaded through host"
        );
        return Ok(ReleaseImageData {
            data_url: format!("data:{mime};base64,{}", STANDARD.encode(bytes)),
            mime: mime.to_owned(),
            bytes: diagnostics.bytes,
            source_host: diagnostics.original_host,
        });
    }

    Err(fetch_error(
        &diagnostics,
        "release image download failed",
        true,
    ))
}

fn validate_trusted_url(raw: &str) -> Result<url::Url, &'static str> {
    let parsed = validate_https_url(raw).map_err(|_| "only public HTTPS image URLs are allowed")?;
    let host = parsed
        .host_str()
        .ok_or("release image URL has no host")?
        .to_ascii_lowercase();
    if !trusted_hosts().any(|trusted| trusted.eq_ignore_ascii_case(&host)) {
        return Err("release image host is not trusted");
    }
    Ok(parsed)
}

fn trusted_hosts() -> impl Iterator<Item = &'static str> {
    TRUSTED_HOSTS_RAW
        .split(',')
        .map(str::trim)
        .filter(|host| !host.is_empty())
}

fn normalize_reported_mime(value: &str) -> String {
    value
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase()
}

fn normalize_image_mime(value: &str) -> Option<&'static str> {
    match value {
        "image/png" => Some("image/png"),
        "image/jpeg" => Some("image/jpeg"),
        "image/webp" => Some("image/webp"),
        "image/gif" => Some("image/gif"),
        "image/avif" => Some("image/avif"),
        _ => None,
    }
}

fn matches_image_signature(mime: &str, bytes: &[u8]) -> bool {
    match mime {
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
        "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "image/webp" => bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP",
        "image/avif" => {
            bytes.len() >= 12
                && &bytes[4..8] == b"ftyp"
                && (&bytes[8..12] == b"avif" || &bytes[8..12] == b"avis")
        }
        _ => false,
    }
}

fn host_for_log(raw: &str) -> String {
    url::Url::parse(raw)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .unwrap_or_else(|| "<invalid>".to_owned())
}

fn fetch_error(
    diagnostics: &FetchDiagnostics,
    reason: &'static str,
    retryable: bool,
) -> SerializableError {
    let status = diagnostics
        .status
        .map(|value| value.to_string())
        .unwrap_or_else(|| "none".to_owned());
    let mime = diagnostics.mime.as_deref().unwrap_or("unknown");
    tracing::warn!(
        original_host = %diagnostics.original_host,
        request_host = %diagnostics.request_host,
        status = diagnostics.status,
        mime,
        bytes = diagnostics.bytes,
        reason,
        "release image host load failed"
    );
    let message = format!(
        "{reason}; host={}; status={status}; mime={mime}; bytes={}",
        diagnostics.original_host, diagnostics.bytes
    );
    if retryable {
        SerializableError::retryable(ERROR_CODE, message)
    } else {
        SerializableError::new(ERROR_CODE, message)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn configured_oss_host_is_allowed_without_query_logging() {
        let host = trusted_hosts().next().expect("default trusted host");
        let url = format!("https://{host}/release/image.png?Signature=secret");
        let parsed = validate_trusted_url(&url).expect("trusted image URL");
        assert_eq!(parsed.host_str(), Some(host));
        assert_eq!(host_for_log(&url), host);
    }

    #[test]
    fn insecure_and_untrusted_image_urls_are_rejected() {
        assert!(validate_trusted_url(
            "http://release-images.example.com/a.png"
        )
        .is_err());
        assert!(validate_trusted_url("https://127.0.0.1/a.png").is_err());
        assert!(validate_trusted_url("https://example.com/a.png").is_err());
    }

    #[test]
    fn only_safe_raster_image_mimes_are_allowed() {
        assert_eq!(
            normalize_image_mime(&normalize_reported_mime("image/png; charset=binary")),
            Some("image/png")
        );
        assert_eq!(
            normalize_image_mime(&normalize_reported_mime("IMAGE/JPEG")),
            Some("image/jpeg")
        );
        assert_eq!(normalize_image_mime("image/svg+xml"), None);
        assert_eq!(normalize_image_mime("text/html"), None);
    }

    #[test]
    fn declared_mime_must_match_file_signature() {
        assert!(matches_image_signature(
            "image/png",
            b"\x89PNG\r\n\x1a\nrest"
        ));
        assert!(matches_image_signature(
            "image/jpeg",
            b"\xff\xd8\xff\xe0rest"
        ));
        assert!(matches_image_signature("image/gif", b"GIF89arest"));
        assert!(matches_image_signature(
            "image/webp",
            b"RIFF\x04\x00\x00\x00WEBPrest"
        ));
        assert!(matches_image_signature(
            "image/avif",
            b"\x00\x00\x00\x18ftypavifrest"
        ));
        assert!(!matches_image_signature("image/png", b"<html>"));
    }
}
