//! 事件连接传输：SSE / WebSocket 建连、凭据注入与帧解析，事件交给 [`PluginEventService::deliver`]。
//! 每次建连前先过 `target::guard_target` 的私网判定。

use base64::Engine as _;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

use crate::plugin::credentials;
use crate::plugin::host_net::HostNetCredentialInjection;
use crate::plugin::manifest::PluginEventChannelKind;

use super::inbox::update_channel_connected;
use super::{
    EventSpec, PluginEventService, CONNECT_TIMEOUT, MAX_BINARY_EVENT_BYTES, MAX_EVENT_BYTES,
    MAX_SSE_BUFFER_BYTES,
};
use sse_event::SseEvent;
use target::{dial_websocket, guard_target, DialError};

#[path = "sse_event.rs"]
mod sse_event;
#[path = "target.rs"]
mod target;

impl PluginEventService {
    pub(super) async fn run_sse(
        &self,
        spec: &EventSpec,
        cancel: &mut watch::Receiver<bool>,
        failures: &mut u32,
        last_event_id: &mut Option<String>,
    ) -> Result<(), String> {
        let target = guard_target(spec, &self.lookup).await?;
        let client = target
            .pin(reqwest::Client::builder())
            .connect_timeout(CONNECT_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|error| error.to_string())?;
        let mut force_oauth_refresh = false;
        let response = loop {
            let (url, headers) = self.connection_auth(spec, force_oauth_refresh).await?;
            let mut request = client
                .get(url)
                .header(reqwest::header::ACCEPT, "text/event-stream")
                .header(reqwest::header::CACHE_CONTROL, "no-cache");
            for (name, value) in headers {
                request = request.header(name, value);
            }
            if let Some(event_id) = last_event_id.as_deref() {
                request = request.header("last-event-id", event_id);
            }
            let response = request.send().await.map_err(|error| error.to_string())?;
            if response.status() == reqwest::StatusCode::UNAUTHORIZED && !force_oauth_refresh {
                force_oauth_refresh = true;
                continue;
            }
            break response;
        };
        if !response.status().is_success() {
            return Err(format!("PLUGIN_EVENT_HTTP_STATUS:{}", response.status()));
        }
        update_channel_connected(spec)?;
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default();
        if !content_type
            .split(';')
            .next()
            .is_some_and(|value| value.trim().eq_ignore_ascii_case("text/event-stream"))
        {
            return Err("PLUGIN_EVENT_SSE_CONTENT_TYPE_INVALID".to_owned());
        }
        let mut stream = response.bytes_stream();
        let mut buffer = Vec::new();
        let mut event = SseEvent::default();
        loop {
            tokio::select! {
                _ = cancel.changed() => return Ok(()),
                chunk = stream.next() => {
                    let Some(chunk) = chunk else { return Err("PLUGIN_EVENT_STREAM_CLOSED".to_owned()) };
                    let chunk = chunk.map_err(|error| error.to_string())?;
                    if buffer.len().saturating_add(chunk.len()) > MAX_SSE_BUFFER_BYTES {
                        return Err("PLUGIN_EVENT_PAYLOAD_TOO_LARGE".to_owned());
                    }
                    buffer.extend_from_slice(&chunk);
                    while let Some(position) = buffer.iter().position(|byte| *byte == b'\n') {
                        let mut line = buffer.drain(..=position).collect::<Vec<_>>();
                        if line.last() == Some(&b'\n') { line.pop(); }
                        if line.last() == Some(&b'\r') { line.pop(); }
                        if line.is_empty() {
                            if let Some(payload) = event.take_payload() {
                                self.deliver(spec, payload.clone()).await?;
                                if let Some(event_id) = payload.get("id").and_then(Value::as_str) {
                                    *last_event_id = Some(event_id.to_owned());
                                }
                                *failures = 0;
                            }
                        } else {
                            event.consume_line(&line)?;
                        }
                    }
                }
            }
        }
    }

    pub(super) async fn run_websocket(
        &self,
        spec: &EventSpec,
        cancel: &mut watch::Receiver<bool>,
        failures: &mut u32,
    ) -> Result<(), String> {
        let target = guard_target(spec, &self.lookup).await?;
        let mut force_oauth_refresh = false;
        let stream = loop {
            let (url, headers) = self.connection_auth(spec, force_oauth_refresh).await?;
            let mut request = url
                .as_str()
                .into_client_request()
                .map_err(|error| error.to_string())?;
            for (name, value) in headers {
                request.headers_mut().insert(
                    name.parse::<tokio_tungstenite::tungstenite::http::HeaderName>()
                        .map_err(|_| "PLUGIN_EVENT_HEADER_INVALID".to_owned())?,
                    value
                        .parse()
                        .map_err(|_| "PLUGIN_EVENT_HEADER_INVALID".to_owned())?,
                );
            }
            if !spec.channel.protocols.is_empty() {
                request.headers_mut().insert(
                    tokio_tungstenite::tungstenite::http::header::SEC_WEBSOCKET_PROTOCOL,
                    spec.channel
                        .protocols
                        .join(", ")
                        .parse()
                        .map_err(|_| "PLUGIN_EVENT_WEBSOCKET_PROTOCOL_INVALID".to_owned())?,
                );
            }
            let connected =
                tokio::time::timeout(CONNECT_TIMEOUT, dial_websocket(&target, &url, request))
                    .await
                    .map_err(|_| "PLUGIN_EVENT_CONNECT_TIMEOUT".to_owned())?;
            match connected {
                Ok(stream) => break stream,
                Err(DialError::Unauthorized) if !force_oauth_refresh => {
                    force_oauth_refresh = true;
                }
                Err(DialError::Unauthorized) => {
                    return Err(format!(
                        "PLUGIN_EVENT_HTTP_STATUS:{}",
                        reqwest::StatusCode::UNAUTHORIZED
                    ));
                }
                Err(DialError::Failed(error)) => return Err(error),
            }
        };
        let (mut sink, mut source) = stream.split();
        update_channel_connected(spec)?;
        loop {
            tokio::select! {
                _ = cancel.changed() => {
                    let _ = sink.send(Message::Close(None)).await;
                    return Ok(());
                }
                message = source.next() => {
                    let Some(message) = message else { return Err("PLUGIN_EVENT_STREAM_CLOSED".to_owned()) };
                    match message.map_err(|error| error.to_string())? {
                        Message::Text(text) => {
                            if text.len() > MAX_EVENT_BYTES {
                                return Err("PLUGIN_EVENT_PAYLOAD_TOO_LARGE".to_owned());
                            }
                            *failures = 0;
                            let data = parse_text_payload(text.as_ref());
                            let webhook = spec.channel.kind == PluginEventChannelKind::Webhook;
                            let relay_id = webhook.then(|| data.get("id").and_then(Value::as_str).map(str::to_owned)).flatten();
                            let event_type = if webhook { "webhook" } else { "message" };
                            self.deliver(spec, event_payload(event_type, relay_id.clone(), data)).await?;
                            if let Some(id) = relay_id {
                                let ack = json!({"type":"ack","id":id}).to_string();
                                sink.send(Message::Text(ack)).await.map_err(|error| error.to_string())?;
                            }
                        }
                        Message::Binary(bytes) => {
                            if bytes.len() > MAX_BINARY_EVENT_BYTES {
                                return Err("PLUGIN_EVENT_PAYLOAD_TOO_LARGE".to_owned());
                            }
                            *failures = 0;
                            self.deliver(spec, event_payload(
                                "binary",
                                None,
                                json!({"data_base64": base64::engine::general_purpose::STANDARD.encode(bytes)})
                            )).await?;
                        }
                        Message::Ping(bytes) => sink.send(Message::Pong(bytes)).await.map_err(|error| error.to_string())?,
                        Message::Close(_) => return Err("PLUGIN_EVENT_STREAM_CLOSED".to_owned()),
                        Message::Pong(_) | Message::Frame(_) => {}
                    }
                }
            }
        }
    }

    async fn connection_auth(
        &self,
        spec: &EventSpec,
        force_oauth_refresh: bool,
    ) -> Result<(url::Url, Vec<(String, String)>), String> {
        let mut url = url::Url::parse(&spec.channel.url)
            .map_err(|_| "PLUGIN_EVENT_URL_INVALID".to_owned())?;
        let credential_url = credential_url(&url)?;
        let caller = self.caller(spec);
        let resolved = credentials::resolve_for_fetch(
            &self.keyring,
            &self.oauth,
            &spec.scope,
            &caller,
            &spec.channel.credential_refs,
            credential_url.as_str(),
            force_oauth_refresh,
        )
        .await?;
        let mut headers = Vec::new();
        for injection in resolved.injections {
            if injection.location == crate::plugin::manifest::PluginCredentialLocation::Header
                && matches!(
                    injection.name.to_ascii_lowercase().as_str(),
                    "host"
                        | "connection"
                        | "upgrade"
                        | "sec-websocket-key"
                        | "sec-websocket-version"
                        | "sec-websocket-protocol"
                        | "content-length"
                )
            {
                return Err("PLUGIN_EVENT_CREDENTIAL_HEADER_DENIED".to_owned());
            }
            apply_injection(&mut url, &mut headers, injection);
        }
        Ok((url, headers))
    }
}

pub(super) fn credential_url(url: &url::Url) -> Result<url::Url, String> {
    let mut normalized = url.clone();
    match normalized.scheme() {
        "wss" => normalized
            .set_scheme("https")
            .map_err(|_| "PLUGIN_EVENT_URL_INVALID".to_owned())?,
        "ws" => normalized
            .set_scheme("http")
            .map_err(|_| "PLUGIN_EVENT_URL_INVALID".to_owned())?,
        _ => {}
    }
    Ok(normalized)
}

fn apply_injection(
    url: &mut url::Url,
    headers: &mut Vec<(String, String)>,
    injection: HostNetCredentialInjection,
) {
    let value = format!("{}{}", injection.prefix, injection.secret);
    match injection.location {
        crate::plugin::manifest::PluginCredentialLocation::Header => {
            headers.push((injection.name, value));
        }
        crate::plugin::manifest::PluginCredentialLocation::Query => {
            url.query_pairs_mut().append_pair(&injection.name, &value);
        }
    }
}

fn parse_text_payload(text: &str) -> Value {
    serde_json::from_str(text).unwrap_or_else(|_| Value::String(text.to_owned()))
}

fn event_payload(event_type: &str, id: Option<String>, data: Value) -> Value {
    json!({ "type": event_type, "id": id, "data": data })
}
