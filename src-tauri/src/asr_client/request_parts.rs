//! 拼请求用的小件：可选参数、上传超时、正文长度、路径段编码。

use super::constants::{UPLOAD_MIN_BYTES_PER_SECOND, UPLOAD_TIMEOUT_BASE};
use super::errors::AsrError;
use super::transport::unreadable;
use super::types::{AsrBody, AsrSubmit};
use super::wire;
use std::time::Duration;

/// 可选的模型与语言：DAB 放查询串，核心放表单字段（两边同名）。
pub(super) fn submit_options(request: &AsrSubmit) -> Vec<(&'static str, String)> {
    let mut options = Vec::new();
    if let Some(model) = request.model.as_ref() {
        options.push((wire::QUERY_MODEL, model.clone()));
    }
    if let Some(language) = request.language.as_ref() {
        options.push((wire::QUERY_LANGUAGE, language.clone()));
    }
    options
}

/// 上传超时 = 基数 + 字节数 ÷ 最低速率。
pub(super) fn upload_timeout(length: u64) -> Duration {
    UPLOAD_TIMEOUT_BASE + Duration::from_secs(length / UPLOAD_MIN_BYTES_PER_SECOND)
}

pub(super) async fn body_length(body: &AsrBody) -> Result<u64, AsrError> {
    match body {
        AsrBody::Bytes(bytes) => Ok(bytes.len() as u64),
        AsrBody::File(path) => Ok(tokio::fs::metadata(path).await.map_err(unreadable)?.len()),
    }
}

/// task_id 不透明、原样带回；放进路径前只做百分号编码，防止其中的 `/`、`?` 改变路径。
pub(super) fn encode_segment(value: &str) -> String {
    value
        .bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (byte as char).to_string()
            }
            other => format!("%{other:02X}"),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::asr_client::AsrMode;

    #[test]
    fn upload_timeout_grows_with_size() {
        assert_eq!(upload_timeout(0), UPLOAD_TIMEOUT_BASE);
        assert_eq!(
            upload_timeout(UPLOAD_MIN_BYTES_PER_SECOND * 10),
            UPLOAD_TIMEOUT_BASE + Duration::from_secs(10)
        );
    }

    #[test]
    fn task_ids_are_percent_encoded_in_paths() {
        assert_eq!(encode_segment("abc-1_2.3~"), "abc-1_2.3~");
        assert_eq!(encode_segment("a/b?c"), "a%2Fb%3Fc");
    }

    #[test]
    fn submit_options_skip_missing_values() {
        let request = AsrSubmit {
            body: AsrBody::Bytes(Vec::new()),
            filename: "a.wav".into(),
            mode: AsrMode::Text,
            model: None,
            language: Some("zh".into()),
        };
        assert_eq!(
            submit_options(&request),
            vec![(wire::QUERY_LANGUAGE, "zh".to_string())]
        );
    }
}
