//! 受控 HTTPS GET（手动重定向 + SSRF 复检）。

use super::constants::{
    ACCEPT_HEADER, DEFAULT_TIMEOUT_SECS, MAX_DOWNLOAD_BYTES, MAX_TIMEOUT_SECS, USER_AGENT,
};
use super::error::WebResearchError;
use crate::security::outbound_url::{
    resolve_public_addresses, validate_https_url, OutboundUrlError, MAX_REDIRECTS,
};
use futures_util::StreamExt;

pub struct FetchedBody {
    pub final_url: String,
    pub content_type: String,
    pub bytes: Vec<u8>,
}

fn map_url_error(error: OutboundUrlError) -> WebResearchError {
    match error {
        OutboundUrlError::Invalid => WebResearchError::Validation("URL 无效或无法解析主机".into()),
        OutboundUrlError::Insecure => WebResearchError::Insecure(
            "仅允许公网 HTTPS（拒绝私网/非 443/http；域名经 Clash Fake-IP 解析除外）".into(),
        ),
    }
}

pub async fn get_limited(
    url: &str,
    timeout_secs: Option<u64>,
) -> Result<FetchedBody, WebResearchError> {
    let timeout = timeout_secs
        .unwrap_or(DEFAULT_TIMEOUT_SECS)
        .clamp(1, MAX_TIMEOUT_SECS);
    let mut current = validate_https_url(url.trim()).map_err(map_url_error)?;

    for redirect_count in 0..=MAX_REDIRECTS {
        let (host, addresses) = resolve_public_addresses(&current)
            .await
            .map_err(map_url_error)?;
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .resolve_to_addrs(&host, &addresses)
            .timeout(std::time::Duration::from_secs(timeout))
            .build()
            .map_err(|err| WebResearchError::Internal(format!("HTTP 客户端创建失败: {err}")))?;

        let response = client
            .get(current.clone())
            .header(reqwest::header::USER_AGENT, USER_AGENT)
            .header(reqwest::header::ACCEPT, ACCEPT_HEADER)
            .send()
            .await
            .map_err(|err| WebResearchError::Network(format!("请求失败: {err}")))?;

        if response.status().is_redirection() {
            if redirect_count == MAX_REDIRECTS {
                return Err(WebResearchError::Network("重定向次数过多".into()));
            }
            let location = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|value| value.to_str().ok())
                .ok_or_else(|| WebResearchError::Network("重定向缺少 Location".into()))?;
            let next = current
                .join(location)
                .map_err(|err| WebResearchError::Network(format!("重定向 URL 无效: {err}")))?;
            current = validate_https_url(next.as_str()).map_err(map_url_error)?;
            continue;
        }

        if !response.status().is_success() {
            return Err(WebResearchError::Network(format!(
                "HTTP {}",
                response.status().as_u16()
            )));
        }

        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_string();

        if response
            .content_length()
            .is_some_and(|size| size as usize > MAX_DOWNLOAD_BYTES)
        {
            return Err(WebResearchError::TooLarge(format!(
                "响应超过 {MAX_DOWNLOAD_BYTES} 字节上限"
            )));
        }

        let mut bytes = Vec::new();
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk =
                chunk.map_err(|err| WebResearchError::Network(format!("读取正文失败: {err}")))?;
            if bytes.len().saturating_add(chunk.len()) > MAX_DOWNLOAD_BYTES {
                return Err(WebResearchError::TooLarge(format!(
                    "响应超过 {MAX_DOWNLOAD_BYTES} 字节上限"
                )));
            }
            bytes.extend_from_slice(&chunk);
        }

        return Ok(FetchedBody {
            final_url: current.to_string(),
            content_type,
            bytes,
        });
    }

    Err(WebResearchError::Network("重定向次数过多".into()))
}
