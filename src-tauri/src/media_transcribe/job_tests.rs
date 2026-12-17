//! 编排测试：真跑随包 ffmpeg，识别服务用脚本化的传输层回放（夹具见 `test_support`）。
//! 说话人 / 时间戳 / 裁剪 / 分段标签见 `job_feature_tests.rs`，下面的助手两边共用。

use super::*;
use crate::asr_client::{AsrErrorKind, AsrTiming};
use crate::media_transcribe::constants::TEMP_ROOT_DIR;
use crate::media_transcribe::render::inline;
use crate::media_transcribe::test_support::{
    accepted, bundled_ffmpeg, completed, fixture, json, text_capability, tone, write_wav, Fixture,
    Scripted,
};

pub(super) fn options(speakers: bool, timestamps: bool) -> TranscribeOptions {
    TranscribeOptions {
        speakers,
        timestamps,
        formats: Vec::new(),
        trim: None,
        language: None,
    }
}

pub(super) fn query(transport: &Scripted, index: usize, key: &str) -> Option<String> {
    let seen = transport.seen();
    let found = seen[index].1.iter().find(|(name, _)| *name == key);
    found.map(|(_, value)| value.clone())
}

fn client<'a>(transport: &'a Scripted, scope: &str) -> AsrClient<&'a Scripted> {
    let mut client = AsrClient::with_transport(transport, scope);
    client.timing = AsrTiming {
        first_delay: Duration::ZERO,
        interval_min: Duration::ZERO,
        interval_step: Duration::ZERO,
        interval_max: Duration::ZERO,
        queue_full_backoff: Duration::ZERO,
        queue_full_max_backoff: Duration::ZERO,
    };
    client
}

pub(super) async fn run_job(
    fixture: &Fixture,
    transport: &Scripted,
    scope: &str,
    options: TranscribeOptions,
    cancel: &AsrCancel,
) -> Result<JobOutcome, JobError> {
    let client = client(transport, scope);
    let ffmpeg = bundled_ffmpeg();
    let env = JobEnv {
        client: &client,
        ffmpeg: &ffmpeg,
        temp_root: &fixture.temp_root,
        cancel,
    };
    let request = JobRequest {
        source: fixture.source.clone(),
        options,
    };
    run(&env, &request).await
}

/// 纯文本输出、不取消的常见情形。
async fn run_text(
    fixture: &Fixture,
    transport: &Scripted,
    scope: &str,
) -> Result<JobOutcome, JobError> {
    run_job(
        fixture,
        transport,
        scope,
        options(false, false),
        &AsrCancel::default(),
    )
    .await
}

/// 任务结束后（成功、失败、取消）临时目录里不留任务目录。
pub(super) fn assert_temp_cleaned(fixture: &Fixture) {
    let root = fixture.temp_root.join(TEMP_ROOT_DIR);
    let left = std::fs::read_dir(&root).map_or(0, |entries| entries.count());
    assert_eq!(left, 0, "临时任务目录没有清掉");
}

#[tokio::test]
async fn short_tone_is_transcribed_in_one_opus_segment() {
    let fixture = tone("录音 1.wav", 3.0);
    let transport = Scripted::new(vec![
        text_capability(),
        accepted("t1"),
        completed(r#"{"text":"你好"}"#),
    ]);
    let outcome = run_text(&fixture, &transport, "job-ok").await.unwrap();
    assert_eq!(inline(&outcome.transcript, false), "你好");
    assert_eq!(outcome.segment_count, 1);
    assert!(outcome.warnings.is_empty() && outcome.trim.is_none());
    assert!((outcome.duration_secs - 3.0).abs() < 0.1);
    let seen = transport.seen();
    assert_eq!(seen.len(), 3);
    assert!(seen[0].0.ends_with("/capability"));
    let filename = seen[1].1.iter().find(|(key, _)| *key == "filename");
    assert!(filename.is_some_and(|(_, value)| value.ends_with(".opus")));
    assert_temp_cleaned(&fixture);
}

#[tokio::test]
async fn disabled_capability_is_reported_as_not_enabled_before_any_work() {
    let fixture = tone("a.wav", 1.0);
    let off =
        r#"{"enabled":false,"reason":"disabled","modes":[],"max_upload_bytes":0,"models":[]}"#;
    let transport = Scripted::new(vec![json(200, off)]);
    let error = run_text(&fixture, &transport, "job-off").await.unwrap_err();
    assert_eq!(error.code, codes::MEDIA_TRANSCRIBE_DISABLED);
    assert!(error.message.contains("语音识别未开通"));
    assert_eq!(transport.paths().len(), 1);
}

#[tokio::test]
async fn digital_silence_is_not_submitted() {
    let fixture = fixture("quiet.wav", |path| write_wav(path, 2.0, 0.0));
    let transport = Scripted::new(vec![text_capability()]);
    let error = run_text(&fixture, &transport, "job-quiet")
        .await
        .unwrap_err();
    assert_eq!(error.code, codes::MEDIA_TRANSCRIBE_NO_SPEECH);
    assert_eq!(transport.paths().len(), 1);
    assert_temp_cleaned(&fixture);
}

#[tokio::test]
async fn garbage_input_is_unreadable() {
    let garbage = |path: &Path| std::fs::write(path, b"not a media file").unwrap();
    let fixture = fixture("broken.mp4", garbage);
    let transport = Scripted::new(vec![text_capability()]);
    let error = run_text(&fixture, &transport, "job-bad").await.unwrap_err();
    assert_eq!(error.code, codes::MEDIA_TRANSCRIBE_UNREADABLE);
}

#[tokio::test]
async fn asr_failure_is_passed_through_with_its_code() {
    let fixture = tone("a.wav", 2.0);
    let transport = Scripted::new(vec![
        text_capability(),
        accepted("t1"),
        json(200, r#"{"status":"failed","error":"识别失败"}"#),
    ]);
    let error = run_text(&fixture, &transport, "job-fail")
        .await
        .unwrap_err();
    assert_eq!(error.code, codes::MEDIA_TRANSCRIBE_ASR_FAILED);
    assert_eq!(error.asr_code, Some(AsrErrorKind::TaskFailed.code()));
    assert_temp_cleaned(&fixture);
}

#[tokio::test]
async fn cancel_while_waiting_abandons_the_task_and_cleans_up() {
    let fixture = tone("a.wav", 2.0);
    let cancel = AsrCancel::default();
    // 第 3 个请求（第一次查询，仍在排队）时用户点了停止：客户端顺手取消排队中的任务。
    let mut transport = Scripted::new(vec![
        text_capability(),
        accepted("t1"),
        json(200, r#"{"status":"waiting"}"#),
        json(200, "{}"),
    ]);
    transport.cancel_at = Some((3, cancel.clone()));
    let plain = options(false, false);
    let error = run_job(&fixture, &transport, "job-cancel", plain, &cancel).await;
    assert_eq!(error.unwrap_err(), JobError::cancelled());
    assert_eq!(transport.paths().last().unwrap(), "POST /tasks/t1/cancel");
    assert_temp_cleaned(&fixture);
}

#[tokio::test]
async fn cancel_before_ffmpeg_stops_without_submitting() {
    let fixture = tone("a.wav", 2.0);
    let cancel = AsrCancel::default();
    cancel.cancel();
    let transport = Scripted::new(vec![text_capability()]);
    let plain = options(false, false);
    let error = run_job(&fixture, &transport, "job-precancel", plain, &cancel).await;
    assert_eq!(error.unwrap_err(), JobError::cancelled());
    assert_eq!(transport.paths().len(), 1);
    assert_temp_cleaned(&fixture);
}

#[test]
fn ffmpeg_timeout_grows_with_media_length() {
    assert!(ffmpeg_timeout(60.0) > FFMPEG_TIMEOUT_BASE);
    assert!(ffmpeg_timeout(600.0) > ffmpeg_timeout(60.0));
}
