use base64::Engine;
use futures_util::StreamExt;
use std::time::{Duration, Instant};

use super::address_policy::{resolve_target, NetTargetPolicy};
use super::{
    internal_error, invalid_request, request_too_large, response_too_large,
    HostNetCredentialInjection, HostNetFetchRequest, HostNetFetchedResponse, ALLOWED_METHODS,
    DEFAULT_TIMEOUT_MS, MAX_REQUEST_BODY_BYTES, MAX_RESPONSE_BODY_BYTES, MAX_TIMEOUT_MS,
};
use crate::commands::error::SerializableError;
use crate::plugin::manifest::PluginCredentialLocation;

pub async fn fetch_with_credentials(
    params_json: &str,
    credentials: Vec<HostNetCredentialInjection>,
    policy: NetTargetPolicy,
) -> Result<HostNetFetchedResponse, SerializableError> {
    let request: HostNetFetchRequest = serde_json::from_str(params_json)
        .map_err(|error| invalid_request(format!("invalid fetch request: {error}")))?;
    let method = request.method.to_ascii_uppercase();
    if !ALLOWED_METHODS.contains(&method.as_str()) {
        return Err(invalid_request(format!(
            "unsupported HTTP method: {method}"
        )));
    }
    let mut url = url::Url::parse(&request.url)
        .map_err(|error| invalid_request(format!("invalid URL: {error}")))?;
    let audit_host = url.host_str().unwrap_or_default().to_owned();
    if !matches!(url.scheme(), "http" | "https") {
        return Err(SerializableError::new(
            crate::plugin::codes::PLUGIN_HOST_NET_DENIED,
            "Only http and https URLs are allowed",
        ));
    }
    let body = decode_request_body(request.body.as_deref(), request.body_encoding.as_deref())?;

    let timeout_ms = request
        .timeout_ms
        .unwrap_or(DEFAULT_TIMEOUT_MS)
        .clamp(100, MAX_TIMEOUT_MS);
    let max_bytes = request
        .max_bytes
        .unwrap_or(MAX_RESPONSE_BODY_BYTES)
        .min(MAX_RESPONSE_BODY_BYTES);
    if max_bytes == 0 {
        return Err(invalid_request("max_bytes must be greater than zero"));
    }
    let timeout = Duration::from_millis(timeout_ms);
    // 重定向不自动跟随（3xx 原样交给插件）：插件再发的请求会重新走一遍地址判定，
    // 服务端不能借 Location 把请求转到内网。
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout);
    if let Some((domain, addrs)) = resolve_target(&url, policy, timeout).await? {
        builder = builder.resolve_to_addrs(&domain, &addrs);
    }
    let client = builder.build().map_err(internal_error)?;
    for name in request.headers.keys() {
        if matches!(
            name.to_ascii_lowercase().as_str(),
            "host" | "content-length" | "connection"
        ) {
            return Err(invalid_request("a restricted request header was supplied"));
        }
    }
    let mut injected_headers = Vec::new();
    for credential in credentials {
        let value = format!("{}{}", credential.prefix, credential.secret);
        match credential.location {
            PluginCredentialLocation::Header => {
                if request
                    .headers
                    .keys()
                    .any(|name| name.eq_ignore_ascii_case(&credential.name))
                {
                    return Err(invalid_request(
                        "a credential-injected header was also supplied by the caller",
                    ));
                }
                injected_headers.push((credential.name, value));
            }
            PluginCredentialLocation::Query => {
                if url
                    .query_pairs()
                    .any(|(name, _)| name == credential.name.as_str())
                {
                    return Err(invalid_request(
                        "a credential-injected query parameter was also supplied by the caller",
                    ));
                }
                url.query_pairs_mut().append_pair(&credential.name, &value);
            }
        }
    }
    let parsed_method = reqwest::Method::from_bytes(method.as_bytes())
        .map_err(|error| invalid_request(error.to_string()))?;
    let mut outgoing = client.request(parsed_method, url);
    for (name, value) in request.headers {
        outgoing = outgoing.header(name, value);
    }
    for (name, value) in injected_headers {
        outgoing = outgoing.header(name, value);
    }
    if let Some(body) = body {
        outgoing = outgoing.body(body);
    }
    let started_at = Instant::now();
    let response = outgoing.send().await.map_err(|error| {
        tracing::debug!(error_kind = ?error.status(), "plugin host network request failed");
        SerializableError::retryable(
            crate::plugin::codes::PLUGIN_HOST_NET_FAILED,
            "network request failed",
        )
    })?;
    if response
        .content_length()
        .is_some_and(|length| length > max_bytes)
    {
        return Err(response_too_large(max_bytes));
    }
    let status = response.status().as_u16();
    let headers = response
        .headers()
        .iter()
        .filter_map(|(name, value)| {
            value
                .to_str()
                .ok()
                .map(|value| (name.to_string(), value.to_owned()))
        })
        .collect();
    let mut stream = response.bytes_stream();
    let mut bytes = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| {
            tracing::debug!(
                is_timeout = error.is_timeout(),
                "plugin host response read failed"
            );
            SerializableError::retryable(
                crate::plugin::codes::PLUGIN_HOST_NET_FAILED,
                "network response read failed",
            )
        })?;
        if bytes.len() as u64 + chunk.len() as u64 > max_bytes {
            return Err(response_too_large(max_bytes));
        }
        bytes.extend_from_slice(&chunk);
    }
    tracing::info!(
        target: "stabledge::plugin_net",
        host = %audit_host,
        method = %method,
        status,
        response_bytes = bytes.len(),
        elapsed_ms = started_at.elapsed().as_millis(),
        "plugin net.fetch completed"
    );
    Ok(HostNetFetchedResponse {
        status,
        headers,
        bytes,
        response_type: request.response_type,
    })
}

pub(super) fn decode_request_body(
    body: Option<&str>,
    encoding: Option<&str>,
) -> Result<Option<Vec<u8>>, SerializableError> {
    let Some(body) = body else {
        return Ok(None);
    };
    match encoding.unwrap_or("utf8") {
        "utf8" => {
            if body.len() > MAX_REQUEST_BODY_BYTES {
                return Err(request_too_large());
            }
            Ok(Some(body.as_bytes().to_vec()))
        }
        "base64" | "binary_base64" => {
            let raw = base64::engine::general_purpose::STANDARD
                .decode(body.trim())
                .map_err(|_| {
                    SerializableError::new(
                        crate::plugin::codes::PLUGIN_HOST_NET_REQUEST_BODY_ENCODING_INVALID,
                        "request body is not valid standard base64",
                    )
                })?;
            if raw.len() > MAX_REQUEST_BODY_BYTES {
                return Err(request_too_large());
            }
            Ok(Some(raw))
        }
        other => Err(invalid_request(format!(
            "unsupported body_encoding: {other}"
        ))),
    }
}
