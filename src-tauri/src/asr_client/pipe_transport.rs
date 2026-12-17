//! Me：转写请求经 sidecar 管道交给 MH 组件（管道方法 `me.audio.transcribe`，对齐稿 v0.1 §9.2）。
//!
//! 请求形状沿用 [`AsrRequest`]（路径不含 `/v1/asr` 前缀，即 `AsrApi::Core` 的路径），音频作为附带的
//! 二进制流；sidecar 里 Me 的适配层把它交给组件的语音识别函数。上层的能力声明、提交、轮询、取消
//! 流程不变，只换传输。日志与错误里不出现本机路径、文件名或音频内容。

use std::time::Duration;

use futures_util::future::BoxFuture;
use serde_json::{json, Value};

use super::errors::{AsrError, AsrErrorKind};
use super::transport::{AsrReply, AsrRequest, AsrTransport, AsrUpload};
use super::types::AsrBody;
use crate::me_core::channel::{
    self, ChannelBlob, ChannelError, ERR_NOT_READY, METHOD_AUDIO_TRANSCRIBE,
};

pub(crate) struct PipeAsrTransport;

fn pairs(items: &[(&'static str, String)]) -> Value {
    Value::Array(
        items
            .iter()
            .map(|(name, value)| json!([name, value]))
            .collect(),
    )
}

/// 管道参数与附带的音频。
fn envelope(request: AsrRequest) -> (Value, Option<ChannelBlob>) {
    let mut params = json!({
        "method": request.method.as_str(),
        "path": request.path,
        "query": pairs(&request.query),
        "headers": pairs(&request.headers),
        "upload": null,
    });
    let Some(AsrUpload {
        body,
        content_type,
        length,
        multipart,
    }) = request.upload
    else {
        return (params, None);
    };
    params["upload"] = json!({
        "content_type": content_type,
        "length": length,
        "multipart": multipart.map(|multipart| json!({
            "file_field": multipart.file_field,
            "filename": multipart.filename,
            "fields": pairs(&multipart.fields),
        })),
    });
    let blob = match body {
        AsrBody::Bytes(bytes) => ChannelBlob::Bytes(bytes),
        AsrBody::File(path) => ChannelBlob::File(path),
    };
    (params, Some(blob))
}

/// 组件回 `{status, body, retry_after_secs?}`；`body` 是识别服务的 JSON 正文。
fn reply(value: Value) -> Result<AsrReply, AsrError> {
    let bad = || AsrError::new(AsrErrorKind::Protocol, "本地模型核心的回复格式不对");
    let status = value
        .get("status")
        .and_then(Value::as_u64)
        .and_then(|status| u16::try_from(status).ok())
        .ok_or_else(bad)?;
    let body = match value.get("body") {
        None | Some(Value::Null) => Vec::new(),
        Some(body) => serde_json::to_vec(body).map_err(|_| bad())?,
    };
    let retry_after = value
        .get("retry_after_secs")
        .and_then(Value::as_u64)
        .map(Duration::from_secs);
    Ok(AsrReply {
        status,
        body,
        retry_after,
    })
}

fn channel_error(error: ChannelError) -> AsrError {
    let kind = if error.code == ERR_NOT_READY {
        AsrErrorKind::Unavailable
    } else {
        AsrErrorKind::Network
    };
    AsrError::new(kind, error.message)
}

impl AsrTransport for PipeAsrTransport {
    fn send(&self, request: AsrRequest) -> BoxFuture<'_, Result<AsrReply, AsrError>> {
        Box::pin(async move {
            let timeout = request.timeout;
            let (params, blob) = envelope(request);
            let value = channel::call(METHOD_AUDIO_TRANSCRIBE, params, blob, timeout)
                .await
                .map_err(channel_error)?;
            reply(value)
        })
    }
}

#[cfg(test)]
mod tests {
    use reqwest::Method;

    use super::super::transport::AsrMultipart;
    use super::*;

    #[test]
    fn upload_travels_as_a_blob_and_metadata_as_params() {
        let request = AsrRequest {
            method: Method::POST,
            path: "/text".into(),
            query: vec![("language", "zh".into())],
            headers: vec![("x-usage-purpose", "voice_input".into())],
            upload: Some(AsrUpload {
                body: AsrBody::Bytes(vec![1, 2, 3]),
                content_type: "audio/wav",
                length: 3,
                multipart: Some(AsrMultipart {
                    file_field: "file",
                    filename: "audio.wav".into(),
                    fields: vec![("model", "m".into())],
                }),
            }),
            timeout: Duration::from_secs(5),
        };
        let (params, blob) = envelope(request);
        assert_eq!(params["method"], "POST");
        assert_eq!(params["path"], "/text");
        assert_eq!(params["query"], json!([["language", "zh"]]));
        assert_eq!(params["upload"]["multipart"]["filename"], "audio.wav");
        assert_eq!(params["upload"]["length"], 3);
        assert!(matches!(blob, Some(ChannelBlob::Bytes(ref bytes)) if bytes == &[1, 2, 3]));
    }

    #[test]
    fn replies_keep_status_body_and_retry_after() {
        let parsed =
            reply(json!({"status": 429, "body": {"error_code": "X"}, "retry_after_secs": 3}))
                .unwrap();
        assert_eq!(parsed.status, 429);
        assert_eq!(parsed.retry_after, Some(Duration::from_secs(3)));
        assert_eq!(
            serde_json::from_slice::<Value>(&parsed.body).unwrap(),
            json!({"error_code": "X"})
        );
        assert!(reply(json!({"body": {}})).is_err());
        assert_eq!(
            channel_error(ChannelError::new(ERR_NOT_READY, "m")).kind,
            AsrErrorKind::Unavailable
        );
    }
}
