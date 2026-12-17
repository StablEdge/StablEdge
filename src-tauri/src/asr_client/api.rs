//! 转写接口的两套路由：团队版的 DAB，Me 的本地核心（第二段对齐稿 v0.2 §2.6、§2.11）。
//! 两边的能力声明、任务状态、识别结果形状相同，只有路径、上传方式、用量头和错误体不同；
//! 上层只按 [`AsrApi`] 取路径，不分支协议细节。

use super::types::AsrMode;
use super::wire;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AsrApi {
    /// DAB `/api/v1/desktop-agent/asr`：原始字节上传，参数走查询串。
    Dab,
    /// 本地核心 `/v1/asr`：multipart 上传，模式即提交路径，带用量用途头。
    /// 只有 Me 形态构造（经管道 `me.audio.transcribe` 转给进程内组件）。
    #[cfg_attr(not(feature = "me"), allow(dead_code))]
    Core,
}

impl AsrApi {
    pub(crate) fn prefix(self) -> &'static str {
        match self {
            Self::Dab => wire::API_PREFIX,
            Self::Core => wire::CORE_API_PREFIX,
        }
    }

    pub(crate) fn capability_path(self) -> String {
        match self {
            Self::Dab => wire::PATH_CAPABILITY,
            Self::Core => wire::CORE_PATH_MODELS,
        }
        .to_string()
    }

    pub(crate) fn submit_path(self, mode: AsrMode) -> String {
        match self {
            Self::Dab => wire::PATH_TASKS.to_string(),
            Self::Core => format!("/{}", mode.as_wire()),
        }
    }

    /// 提交成功的状态码：DAB 202，核心 200（与 MH 服务端同形）。
    pub(crate) fn submit_status(self) -> u16 {
        match self {
            Self::Dab => wire::HTTP_ACCEPTED,
            Self::Core => wire::HTTP_OK,
        }
    }

    /// `task_id` 须已按路径段编码。
    pub(crate) fn task_path(self, task_id: &str) -> String {
        match self {
            Self::Dab => format!("{}/{task_id}", wire::PATH_TASKS),
            Self::Core => format!("{}/{task_id}", wire::CORE_PATH_TASK),
        }
    }

    /// `task_id` 须已按路径段编码。
    pub(crate) fn cancel_path(self, task_id: &str) -> String {
        match self {
            Self::Dab => format!("{}/{task_id}{}", wire::PATH_TASKS, wire::PATH_CANCEL_SUFFIX),
            Self::Core => format!("{}/{task_id}", wire::CORE_PATH_CANCEL),
        }
    }

    /// 核心按来源记用量用途；DAB 不收这个头。
    pub(crate) fn usage_purpose(self, source: &str) -> Option<String> {
        match self {
            Self::Dab => None,
            Self::Core => Some(source.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn core_routes_follow_the_lite_asr_paths() {
        assert_eq!(AsrApi::Core.prefix(), "/v1/asr");
        assert_eq!(AsrApi::Core.capability_path(), "/models");
        assert_eq!(
            AsrApi::Core.submit_path(AsrMode::TextSpkTime),
            "/text-spk-time"
        );
        assert_eq!(AsrApi::Core.submit_status(), 200);
        assert_eq!(AsrApi::Core.task_path("t%2F1"), "/task/t%2F1");
        assert_eq!(AsrApi::Core.cancel_path("t1"), "/task/cancel/t1");
        assert_eq!(
            AsrApi::Core.usage_purpose("voice_input").as_deref(),
            Some("voice_input")
        );
    }

    use crate::asr_client::transport::{AsrMultipart, AsrReply, AsrRequest, AsrTransport};
    use crate::asr_client::types::{AsrBody, AsrSubmit};
    use crate::asr_client::{AsrClient, AsrError};
    use futures_util::future::BoxFuture;
    use std::sync::Mutex;

    /// 记下请求，按顺序回放预置回复。
    struct Recorder {
        seen: Mutex<Vec<AsrRequest>>,
        replies: Mutex<Vec<AsrReply>>,
    }

    impl AsrTransport for Recorder {
        fn send(&self, request: AsrRequest) -> BoxFuture<'_, Result<AsrReply, AsrError>> {
            self.seen.lock().unwrap().push(request);
            let reply = self.replies.lock().unwrap().remove(0);
            Box::pin(async move { Ok(reply) })
        }
    }

    fn reply(status: u16, body: &str) -> AsrReply {
        AsrReply {
            status,
            body: body.as_bytes().to_vec(),
            retry_after: None,
        }
    }

    #[tokio::test]
    async fn core_submit_sends_multipart_with_usage_tag_and_accepts_200() {
        let recorder = Recorder {
            seen: Mutex::new(Vec::new()),
            replies: Mutex::new(vec![
                reply(200, r#"{"task_id":"t/1","status":"waiting"}"#),
                reply(
                    200,
                    r#"{"task_id":"t/1","status":"cancelled","message":"m"}"#,
                ),
            ]),
        };
        let client = AsrClient::with_transport(&recorder, "me-local:1")
            .for_api(AsrApi::Core)
            .with_usage_source("voice_input");
        let submit = AsrSubmit {
            body: AsrBody::Bytes(vec![1, 2, 3]),
            filename: "C:/secret/name.WAV".into(),
            mode: AsrMode::TextSpk,
            model: Some("m1".into()),
            language: None,
        };
        assert_eq!(client.submit(&submit).await.unwrap(), "t/1");
        client.cancel("t/1").await.unwrap();
        let seen = recorder.seen.lock().unwrap();
        assert_eq!(seen[0].path, "/text-spk");
        assert!(seen[0].query.is_empty());
        assert_eq!(
            seen[0].headers,
            vec![(wire::HEADER_USAGE_PURPOSE, "voice_input".to_string())]
        );
        let upload = seen[0].upload.as_ref().unwrap();
        assert_eq!(
            upload.multipart,
            Some(AsrMultipart {
                file_field: wire::CORE_FIELD_AUDIO,
                filename: "audio.wav".into(),
                fields: vec![(wire::QUERY_MODEL, "m1".to_string())],
            })
        );
        assert_eq!(seen[1].path, "/task/cancel/t%2F1");
    }

    #[test]
    fn dab_routes_are_unchanged() {
        assert_eq!(AsrApi::Dab.prefix(), wire::API_PREFIX);
        assert_eq!(AsrApi::Dab.capability_path(), "/capability");
        assert_eq!(AsrApi::Dab.submit_path(AsrMode::Text), "/tasks");
        assert_eq!(AsrApi::Dab.submit_status(), 202);
        assert_eq!(AsrApi::Dab.task_path("t1"), "/tasks/t1");
        assert_eq!(AsrApi::Dab.cancel_path("t1"), "/tasks/t1/cancel");
        assert_eq!(AsrApi::Dab.usage_purpose("voice_input"), None);
    }
}
