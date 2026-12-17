use super::super::client::AsrTiming;
use super::super::transport::{AsrReply, AsrRequest};
use super::super::types::{AsrBody, AsrCancelOutcome, AsrMode, AsrResult};
use super::*;
use futures_util::future::BoxFuture;
use reqwest::Method;
use std::collections::VecDeque;
use std::sync::Mutex;

/// 记下的一次请求：方法、路径、查询。
type SeenRequest = (Method, String, Vec<(&'static str, String)>);

/// 按顺序回放预设响应，并记下每个请求。
#[derive(Default)]
struct Scripted {
    replies: Mutex<VecDeque<Result<AsrReply, AsrError>>>,
    seen: Mutex<Vec<SeenRequest>>,
    /// 回放到第 N 个请求（从 1 数）时触发取消，模拟用户在那之后点了取消。
    cancel_at: Option<(usize, AsrCancel)>,
}

impl Scripted {
    fn new(replies: Vec<Result<AsrReply, AsrError>>) -> Self {
        Self {
            replies: Mutex::new(replies.into()),
            ..Default::default()
        }
    }

    fn cancel_at(mut self, request_number: usize, cancel: &AsrCancel) -> Self {
        self.cancel_at = Some((request_number, cancel.clone()));
        self
    }

    fn paths(&self) -> Vec<String> {
        let seen = self.seen.lock().unwrap();
        seen.iter()
            .map(|(method, path, _)| format!("{method} {path}"))
            .collect()
    }

    fn query_of(&self, index: usize, key: &str) -> Option<String> {
        let seen = self.seen.lock().unwrap();
        seen[index]
            .2
            .iter()
            .find(|(name, _)| *name == key)
            .map(|(_, value)| value.clone())
    }
}

impl AsrTransport for Scripted {
    fn send(&self, request: AsrRequest) -> BoxFuture<'_, Result<AsrReply, AsrError>> {
        let count = {
            let mut seen = self.seen.lock().unwrap();
            seen.push((
                request.method.clone(),
                request.path.clone(),
                request.query.clone(),
            ));
            seen.len()
        };
        if let Some((at, cancel)) = self.cancel_at.as_ref() {
            if *at == count {
                cancel.cancel();
            }
        }
        let reply = self
            .replies
            .lock()
            .unwrap()
            .pop_front()
            .expect("unexpected request");
        Box::pin(async move { reply })
    }
}

fn json(status: u16, body: &str) -> Result<AsrReply, AsrError> {
    Ok(AsrReply {
        status,
        body: body.as_bytes().to_vec(),
        retry_after: None,
    })
}

fn accepted(task_id: &str) -> Result<AsrReply, AsrError> {
    json(
        202,
        &format!(r#"{{"task_id":"{task_id}","status":"waiting","mode":"text"}}"#),
    )
}

fn status(name: &str) -> Result<AsrReply, AsrError> {
    json(200, &format!(r#"{{"status":"{name}"}}"#))
}

fn completed(text: &str) -> Result<AsrReply, AsrError> {
    json(
        200,
        &format!(
            r#"{{"status":"completed","result":{{"text":"{text}"}},"usage":{{"audio_seconds":2.5,"reused":false}},"model":"m1"}}"#
        ),
    )
}

fn failed(message: &str) -> Result<AsrReply, AsrError> {
    json(
        200,
        &format!(r#"{{"status":"failed","error":"{message}"}}"#),
    )
}

fn error_code(status: u16, code: &str) -> Result<AsrReply, AsrError> {
    json(
        status,
        &format!(r#"{{"detail":{{"code":"{code}","message":"{code}"}}}}"#),
    )
}

fn instant() -> AsrTiming {
    AsrTiming {
        first_delay: Duration::ZERO,
        interval_min: Duration::ZERO,
        interval_step: Duration::ZERO,
        interval_max: Duration::ZERO,
        queue_full_backoff: Duration::ZERO,
        queue_full_max_backoff: Duration::ZERO,
    }
}

fn client<'a>(transport: &'a Scripted, scope: &str) -> AsrClient<&'a Scripted> {
    let mut client = AsrClient::with_transport(transport, scope);
    client.timing = instant();
    client
}

fn wav_request() -> AsrSubmit {
    AsrSubmit {
        body: AsrBody::Bytes(vec![1, 2, 3, 4]),
        filename: "C:\\Users\\someone\\录音 1.WAV".into(),
        mode: AsrMode::Text,
        model: None,
        language: None,
    }
}

const LONG: Duration = Duration::from_secs(60);

async fn run(
    transport: &Scripted,
    cancel: &AsrCancel,
) -> (Result<AsrOutcome, AsrError>, Vec<AsrPhase>) {
    let mut phases = Vec::new();
    let result = client(transport, "flow")
        .transcribe(wav_request(), LONG, |phase| phases.push(phase), cancel)
        .await;
    (result, phases)
}

#[tokio::test]
async fn happy_path_reports_phases_and_usage() {
    let transport = Scripted::new(vec![
        accepted("t/1"),
        status("waiting"),
        status("processing"),
        status("processing"),
        completed("你好"),
    ]);
    let (result, phases) = run(&transport, &AsrCancel::default()).await;
    let outcome = result.unwrap();
    assert_eq!(outcome.result, AsrResult::Text("你好".into()));
    assert_eq!(outcome.usage.unwrap().audio_seconds, 2.5);
    assert_eq!(outcome.model.as_deref(), Some("m1"));
    assert_eq!(
        phases,
        vec![AsrPhase::Uploading, AsrPhase::Waiting, AsrPhase::Processing]
    );
    let paths = transport.paths();
    assert_eq!(paths[0], "POST /tasks");
    assert_eq!(paths[1], "GET /tasks/t%2F1");
    // 原文件名不出本机，只带规整后的扩展名。
    assert_eq!(
        transport.query_of(0, "filename").as_deref(),
        Some("audio.wav")
    );
    assert_eq!(transport.query_of(0, "mode").as_deref(), Some("text"));
    assert_eq!(transport.query_of(0, "model"), None);
}

#[tokio::test]
async fn queue_full_is_resubmitted_then_given_up() {
    let full = || error_code(503, "ASR_TASK_QUEUE_FULL");
    let transport = Scripted::new(vec![full(), full(), accepted("t"), completed("ok")]);
    assert!(run(&transport, &AsrCancel::default()).await.0.is_ok());

    let transport = Scripted::new(vec![full(), full(), full()]);
    let error = run(&transport, &AsrCancel::default()).await.0.unwrap_err();
    assert_eq!(error.kind, AsrErrorKind::QueueFull);
    assert_eq!(
        transport.paths().len(),
        1 + QUEUE_FULL_MAX_RESUBMITS as usize
    );
}

#[tokio::test]
async fn upload_abort_is_resubmitted_once() {
    let aborted = || error_code(400, "ASR_UPLOAD_ABORTED");
    let transport = Scripted::new(vec![aborted(), accepted("t"), completed("ok")]);
    assert!(run(&transport, &AsrCancel::default()).await.0.is_ok());

    let transport = Scripted::new(vec![aborted(), aborted()]);
    let error = run(&transport, &AsrCancel::default()).await.0.unwrap_err();
    assert_eq!(error.kind, AsrErrorKind::UploadFailed);
}

#[tokio::test]
async fn missing_model_refreshes_capability_and_reselects() {
    let capability = r#"{"enabled":true,"modes":["text"],"default_model":"fresh",
        "models":[{"model":"fresh","modes":["text"]}]}"#;
    let transport = Scripted::new(vec![
        error_code(404, "MODEL_NOT_FOUND"),
        json(200, capability),
        accepted("t"),
        completed("ok"),
    ]);
    let mut request = wav_request();
    request.model = Some("stale".into());
    let result = client(&transport, "model-refresh")
        .transcribe(request, LONG, |_| {}, &AsrCancel::default())
        .await;
    assert!(result.is_ok());
    assert_eq!(transport.paths()[1], "GET /capability");
    assert_eq!(transport.query_of(2, "model").as_deref(), Some("fresh"));
}

#[tokio::test]
async fn interrupted_task_is_resubmitted_only_once() {
    let transport = Scripted::new(vec![
        accepted("a"),
        failed(ASR_INTERRUPTED_RETRY_MESSAGE),
        accepted("b"),
        completed("ok"),
    ]);
    assert!(run(&transport, &AsrCancel::default()).await.0.is_ok());

    let transport = Scripted::new(vec![
        accepted("a"),
        failed(ASR_INTERRUPTED_RETRY_MESSAGE),
        accepted("b"),
        failed(ASR_INTERRUPTED_RETRY_MESSAGE),
    ]);
    let error = run(&transport, &AsrCancel::default()).await.0.unwrap_err();
    assert_eq!(error.kind, AsrErrorKind::TaskFailed);

    let transport = Scripted::new(vec![accepted("a"), failed("音频损坏")]);
    let error = run(&transport, &AsrCancel::default()).await.0.unwrap_err();
    assert_eq!(
        (error.kind, error.message.as_str()),
        (AsrErrorKind::TaskFailed, "音频损坏")
    );
    assert_eq!(transport.paths().len(), 2);
}

#[tokio::test]
async fn cancel_while_waiting_calls_the_cancel_endpoint() {
    let cancel = AsrCancel::default();
    let transport = Scripted::new(vec![accepted("t"), status("waiting"), json(200, "{}")])
        .cancel_at(2, &cancel);
    let error = run(&transport, &cancel).await.0.unwrap_err();
    assert_eq!(error.kind, AsrErrorKind::Cancelled);
    assert_eq!(transport.paths().last().unwrap(), "POST /tasks/t/cancel");
}

#[tokio::test]
async fn cancel_while_processing_only_stops_polling() {
    let cancel = AsrCancel::default();
    let transport = Scripted::new(vec![accepted("t"), status("processing")]).cancel_at(2, &cancel);
    let error = run(&transport, &cancel).await.0.unwrap_err();
    assert_eq!(error.kind, AsrErrorKind::Cancelled);
    assert_eq!(transport.paths().len(), 2);
}

#[tokio::test]
async fn cancel_before_start_sends_nothing() {
    let cancel = AsrCancel::default();
    cancel.cancel();
    let transport = Scripted::new(Vec::new());
    let error = run(&transport, &cancel).await.0.unwrap_err();
    assert_eq!(error.kind, AsrErrorKind::Cancelled);
    assert!(transport.paths().is_empty());
}

#[tokio::test]
async fn timeout_abandons_a_waiting_task() {
    let transport = Scripted::new(vec![accepted("t"), json(200, "{}")]);
    let error = client(&transport, "timeout")
        .transcribe(wav_request(), Duration::ZERO, |_| {}, &AsrCancel::default())
        .await
        .unwrap_err();
    assert_eq!(error.kind, AsrErrorKind::Timeout);
    assert_eq!(transport.paths().last().unwrap(), "POST /tasks/t/cancel");
}

#[tokio::test]
async fn transient_poll_errors_are_tolerated_up_to_the_limit() {
    let blip = || Err(AsrError::new(AsrErrorKind::Network, "blip"));
    let transport = Scripted::new(vec![accepted("t"), blip(), json(502, ""), completed("ok")]);
    assert!(run(&transport, &AsrCancel::default()).await.0.is_ok());

    let mut replies = vec![accepted("t")];
    replies.extend((0..=POLL_TRANSIENT_ERROR_LIMIT).map(|_| blip()));
    let transport = Scripted::new(replies);
    assert_eq!(
        run(&transport, &AsrCancel::default())
            .await
            .0
            .unwrap_err()
            .kind,
        AsrErrorKind::Network
    );
}

#[tokio::test]
async fn local_checks_fail_before_any_request() {
    let transport = Scripted::new(Vec::new());
    let client = client(&transport, "local");
    let mut request = wav_request();
    request.filename = "clip.webm".into();
    assert_eq!(
        client.submit(&request).await.unwrap_err().kind,
        AsrErrorKind::FormatUnsupported
    );
    request.filename = "clip.wav".into();
    request.body = AsrBody::Bytes(Vec::new());
    assert_eq!(
        client.submit(&request).await.unwrap_err().kind,
        AsrErrorKind::AudioEmpty
    );
    request.body = AsrBody::File(std::env::temp_dir().join("asr-client-missing-file.wav"));
    assert_eq!(
        client.submit(&request).await.unwrap_err().kind,
        AsrErrorKind::FileUnreadable
    );
    assert!(transport.paths().is_empty());
}

#[tokio::test]
async fn capability_is_cached_per_scope_unless_forced() {
    let body = r#"{"enabled":false,"reason":"disabled"}"#;
    let transport = Scripted::new(vec![json(200, body), json(200, body)]);
    // 缓存按 scope 分条，用本测试独有的 scope，不受并行测试影响。
    let client = client(&transport, "capability-cache-test");
    assert!(!client.capability(false).await.unwrap().enabled);
    assert!(!client.capability(false).await.unwrap().enabled);
    assert_eq!(transport.paths().len(), 1);
    client.capability(true).await.unwrap();
    assert_eq!(transport.paths().len(), 2);
}

#[tokio::test]
async fn cancel_rejected_while_processing_is_reported() {
    let transport = Scripted::new(vec![
        json(400, r#"{"detail":"processing"}"#),
        json(200, "{}"),
    ]);
    let client = client(&transport, "cancel");
    assert_eq!(
        client.cancel("t").await.unwrap(),
        AsrCancelOutcome::AlreadyProcessing
    );
    assert_eq!(
        client.cancel("t").await.unwrap(),
        AsrCancelOutcome::Cancelled
    );
}

#[test]
fn queue_full_backoff_starts_from_retry_after_and_doubles() {
    let timing = AsrTiming::default();
    let first = next_backoff(None, Some(Duration::from_secs(3)), &timing);
    assert_eq!(first, Duration::from_secs(3));
    assert_eq!(
        next_backoff(Some(first), None, &timing),
        Duration::from_secs(6)
    );
    assert_eq!(
        next_backoff(Some(Duration::from_secs(8)), None, &timing),
        timing.queue_full_max_backoff
    );
    assert_eq!(next_backoff(None, None, &timing), timing.queue_full_backoff);
}
