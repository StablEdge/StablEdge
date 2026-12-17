use super::*;
use crate::media_transcribe::constants::WARNING_SPEAKER_MISSING;
use crate::media_transcribe::merge::{merge, SegmentPart, SegmentResult, Sentence};

const GENERATED_AT: &str = "2026-11-17T21:00:00+08:00";

fn options(speakers: bool, timestamps: bool, formats: &[ExportFormat]) -> TranscribeOptions {
    TranscribeOptions {
        speakers,
        timestamps,
        formats: formats.to_vec(),
        trim: None,
        language: None,
    }
}

/// 一句话的结果；`timed` 为假时不带毫秒时间。
fn outcome(text: &str, speaker: Option<&str>, timed: bool) -> JobOutcome {
    let sentence = Sentence {
        speaker: speaker.map(str::to_string),
        text: text.to_string(),
        start_ms: timed.then_some(0),
        end_ms: timed.then_some(1_500),
    };
    let parts = [SegmentPart {
        offset_ms: 0,
        result: SegmentResult::Sentences(vec![sentence]),
    }];
    JobOutcome {
        transcript: merge(&parts, speaker.is_some(), timed),
        duration_secs: 12.5,
        segment_count: 1,
        trim: None,
        warnings: Vec::new(),
    }
}

fn delivery<'a>(
    options: &'a TranscribeOptions,
    source: &'a Path,
    export_dir: Option<PathBuf>,
) -> Delivery<'a> {
    Delivery {
        options,
        source,
        save_to: None,
        export_dir,
        generated_at: GENERATED_AT,
    }
}

#[test]
fn inline_limit_is_counted_in_characters() {
    assert!(!exceeds_inline_limit(&"字".repeat(INLINE_TEXT_LIMIT_CHARS)));
    assert!(exceeds_inline_limit(
        &"字".repeat(INLINE_TEXT_LIMIT_CHARS + 1)
    ));
}

#[tokio::test]
async fn short_text_comes_back_inline_with_switch_echoes() {
    let opts = options(true, false, &[]);
    let source = Path::new("会议.mp4");
    let response = deliver(
        outcome("你好", Some("SPK0"), false),
        delivery(&opts, source, None),
    )
    .await;
    assert_eq!(response.text.as_deref(), Some("SPK0：你好"));
    assert_eq!(response.output, "speakers");
    assert_eq!(response.diarization, "on");
    assert_eq!(response.speakers, ["SPK0"]);
    assert!(response.exports.is_empty() && response.export_errors.is_empty());
    let json = serde_json::to_value(&response).unwrap();
    assert!(json.get("saved_to").is_none() && json.get("trimmed").is_none());
    assert_eq!(json["warnings"], serde_json::json!([]));
}

#[tokio::test]
async fn exports_are_written_without_overwriting_and_missing_times_are_reported() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("transcripts");
    let opts = options(false, false, &[ExportFormat::Txt, ExportFormat::Srt]);
    let source = Path::new("会议.mp4");
    let timed = deliver(
        outcome("你好", None, true),
        delivery(&opts, source, Some(target.clone())),
    )
    .await;
    assert_eq!(timed.exports.len(), 2);
    assert_eq!(timed.exports[1].format, "srt");
    assert_eq!(
        PathBuf::from(&timed.exports[1].path),
        target.join("会议.srt")
    );
    // 第二次同名：加序号，不覆盖。
    let mut untimed = outcome("再见", None, false);
    untimed.warnings.push(WARNING_SPEAKER_MISSING);
    let again = deliver(untimed, delivery(&opts, source, Some(target.clone()))).await;
    assert_eq!(
        PathBuf::from(&again.exports[0].path),
        target.join("会议-2.txt")
    );
    assert_eq!(again.export_errors.len(), 1);
    assert_eq!(
        again.export_errors[0].code,
        codes::MEDIA_TRANSCRIBE_EXPORT_UNAVAILABLE
    );
    assert_eq!(again.text.as_deref(), Some("再见"));
    assert_eq!(again.warnings, [WARNING_SPEAKER_MISSING]);
    let first = std::fs::read_to_string(target.join("会议.srt")).unwrap();
    assert!(first.contains("00:00:00,000 --> 00:00:01,500\n你好"));
}

#[tokio::test]
async fn long_text_is_saved_to_markdown_or_reuses_the_txt_export() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("transcripts");
    let long = "字".repeat(INLINE_TEXT_LIMIT_CHARS + 10);
    let source = Path::new("长会.wav");
    let plain = options(false, false, &[]);
    let saved = deliver(
        outcome(&long, None, false),
        delivery(&plain, source, Some(target.clone())),
    )
    .await;
    assert_eq!(saved.text, None);
    assert_eq!(
        saved.preview.as_ref().unwrap().chars().count(),
        PREVIEW_CHARS
    );
    assert_eq!(
        PathBuf::from(saved.saved_to.unwrap()),
        target.join("长会.md")
    );
    let with_txt = options(false, false, &[ExportFormat::Txt]);
    let reused = deliver(
        outcome(&long, None, false),
        delivery(&with_txt, source, Some(target.clone())),
    )
    .await;
    assert_eq!(
        reused.saved_to.as_deref(),
        Some(reused.exports[0].path.as_str())
    );
    assert!(!target.join("长会-2.md").exists());
}

#[tokio::test]
async fn write_failures_fall_back_to_full_text_with_reason() {
    let dir = tempfile::tempdir().unwrap();
    let opts = options(false, false, &[]);
    let source = Path::new("a.wav");
    // save_to 指向已存在的文件夹：写不进去。
    let mut chosen = delivery(&opts, source, None);
    chosen.save_to = Some(Ok(dir.path().to_path_buf()));
    let response = deliver(outcome("全文", None, false), chosen).await;
    assert_eq!(response.text.as_deref(), Some("全文"));
    assert_eq!(response.saved_to, None);
    let reason = response.save_error.unwrap();
    assert_eq!(reason.code, codes::MEDIA_TRANSCRIBE_OUTPUT_WRITE_FAILED);
    // 超长但没有落点：全文直接回。
    let long = "字".repeat(INLINE_TEXT_LIMIT_CHARS + 1);
    let nowhere = deliver(outcome(&long, None, false), delivery(&opts, source, None)).await;
    assert_eq!(nowhere.text.as_deref(), Some(long.as_str()));
    assert!(nowhere.save_error.is_some());
    // 成功写到 save_to：只回预览和路径。
    let path = dir.path().join("sub").join("out.md");
    let mut chosen = delivery(&opts, source, None);
    chosen.save_to = Some(Ok(path.clone()));
    let saved = deliver(outcome("短", None, false), chosen).await;
    assert_eq!(saved.text, None);
    assert_eq!(saved.preview.as_deref(), Some("短"));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "短");
}
