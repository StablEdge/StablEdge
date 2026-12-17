//! 听写转写的正式实现：把会话线程上的同步调用接到公共 `asr_client`（宿主 → DAB）。
//!
//! 客户端和模型在 `voice_input_start` 开麦前就选好（能力声明不可用时根本不开麦）；这里只负责
//! 提交这段 WAV、把阶段转给会话、在等待期间响应用户取消。

use super::pcm::UPLOAD_EXTENSION;
use super::runtime::Transcriber;
use super::DICTATION_TRANSCRIBE_TIMEOUT;
use crate::asr_client::constants::{CANCEL_CHECK_INTERVAL, UPLOAD_FILENAME_STEM};
use crate::asr_client::{
    AsrBody, AsrCancel, AsrClient, AsrError, AsrErrorKind, AsrMode, AsrOutcome, AsrPhase,
    AsrSubmit, AsrTransport,
};
use std::time::Duration;

pub struct DabTranscriber<T: AsrTransport = Box<dyn AsrTransport>> {
    client: AsrClient<T>,
    model: Option<String>,
    timeout: Duration,
}

impl<T: AsrTransport> DabTranscriber<T> {
    pub fn new(client: AsrClient<T>, model: Option<String>) -> Self {
        Self {
            client,
            model,
            timeout: DICTATION_TRANSCRIBE_TIMEOUT,
        }
    }

    async fn run(
        &self,
        wav: Vec<u8>,
        on_phase: &dyn Fn(AsrPhase),
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Option<String>, String> {
        let cancel = AsrCancel::default();
        let request = AsrSubmit {
            body: AsrBody::Bytes(wav),
            filename: format!("{UPLOAD_FILENAME_STEM}.{UPLOAD_EXTENSION}"),
            mode: AsrMode::Text,
            model: self.model.clone(),
            language: None,
        };
        // 会话的取消信号在 mpsc 上，这里按固定间隔转成 AsrCancel。监视置位后自己永不结束，
        // 由转写流程按阶段收尾（排队中会顺手调取消接口）后返回 `Cancelled`。
        let watch = async {
            while !cancelled() {
                tokio::time::sleep(CANCEL_CHECK_INTERVAL).await;
            }
            cancel.cancel();
            std::future::pending::<Result<AsrOutcome, AsrError>>().await
        };
        let transcribe = self
            .client
            .transcribe(request, self.timeout, on_phase, &cancel);
        let result = tokio::select! {
            result = transcribe => result,
            result = watch => result,
        };
        match result {
            Ok(outcome) => Ok(Some(outcome.result.plain_text().trim().to_string())),
            Err(error) if error.kind == AsrErrorKind::Cancelled => Ok(None),
            Err(error) => Err(error.tagged()),
        }
    }
}

impl<T: AsrTransport> Transcriber for DabTranscriber<T> {
    /// 在会话线程（普通线程，不在异步运行时里）上阻塞等结果。
    fn transcribe(
        &self,
        wav: Vec<u8>,
        on_phase: &dyn Fn(AsrPhase),
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Option<String>, String> {
        crate::runtime::block_on(self.run(wav, on_phase, cancelled))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::asr_client::{AsrReply, AsrRequest, AsrTiming};
    use futures_util::future::BoxFuture;
    use std::cell::RefCell;
    use std::collections::VecDeque;
    use std::sync::Mutex;

    struct Replay(Mutex<VecDeque<(u16, &'static str)>>);

    impl Replay {
        fn new(replies: &[(u16, &'static str)]) -> Self {
            Self(Mutex::new(replies.iter().copied().collect()))
        }
    }

    impl AsrTransport for Replay {
        fn send(&self, _request: AsrRequest) -> BoxFuture<'_, Result<AsrReply, AsrError>> {
            let (status, body) = self
                .0
                .lock()
                .unwrap()
                .pop_front()
                .expect("unexpected request");
            Box::pin(async move {
                Ok(AsrReply {
                    status,
                    body: body.as_bytes().to_vec(),
                    retry_after: None,
                })
            })
        }
    }

    impl DabTranscriber<Replay> {
        fn client_replies_drained(&self) -> bool {
            self.client.transport().0.lock().unwrap().is_empty()
        }
    }

    const ACCEPTED: (u16, &str) = (202, r#"{"task_id":"t","status":"waiting","mode":"text"}"#);
    const WAITING: (u16, &str) = (200, r#"{"status":"waiting"}"#);
    const CANCEL_OK: (u16, &str) = (200, "{}");

    /// 首次查询不等；之后每次间隔 `interval`（测取消时给得比取消检查间隔长）。
    fn transcriber(replies: &[(u16, &'static str)], interval: Duration) -> DabTranscriber<Replay> {
        let mut client = AsrClient::with_transport(Replay::new(replies), "dictation-test");
        client.timing = AsrTiming {
            first_delay: Duration::ZERO,
            interval_min: interval,
            interval_step: Duration::ZERO,
            interval_max: interval,
            queue_full_backoff: Duration::ZERO,
            queue_full_max_backoff: Duration::ZERO,
        };
        DabTranscriber::new(client, Some("m".into()))
    }

    #[test]
    fn completed_text_is_trimmed_and_phases_are_forwarded() {
        let dab = transcriber(
            &[
                ACCEPTED,
                (
                    200,
                    r#"{"status":"completed","result":{"text":"  你好 \n"}}"#,
                ),
            ],
            Duration::ZERO,
        );
        let phases = RefCell::new(Vec::new());
        let text = dab
            .transcribe(
                vec![1, 2],
                &|phase| phases.borrow_mut().push(phase),
                &|| false,
            )
            .unwrap();
        assert_eq!(text.as_deref(), Some("你好"));
        assert_eq!(
            phases.into_inner(),
            vec![AsrPhase::Uploading, AsrPhase::Waiting]
        );
    }

    #[test]
    fn service_errors_are_tagged_with_stable_codes() {
        let failed = (200, r#"{"status":"failed","error":"坏了"}"#);
        let error = transcriber(&[ACCEPTED, failed], Duration::ZERO)
            .transcribe(vec![1], &|_| {}, &|| false)
            .unwrap_err();
        assert!(error.starts_with(crate::asr_client::codes::VOICE_ASR_TASK_FAILED));
        assert!(error.ends_with("坏了"));
    }

    #[test]
    fn user_cancel_while_waiting_returns_none() {
        // 首次查询得到排队中，接着等 5 秒；取消在第二次检查（约 100ms）时生效，
        // 排队中的任务会被顺手取消（消耗 CANCEL_OK）。
        let dab = transcriber(&[ACCEPTED, WAITING, CANCEL_OK], Duration::from_secs(5));
        let checks = RefCell::new(0);
        let cancelled = || {
            *checks.borrow_mut() += 1;
            *checks.borrow() > 1
        };
        let text = dab.transcribe(vec![1], &|_| {}, &cancelled).unwrap();
        assert_eq!(text, None);
        assert!(dab.client_replies_drained());
    }
}
