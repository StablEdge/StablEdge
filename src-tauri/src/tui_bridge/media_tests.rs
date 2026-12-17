use serde_json::json;

use super::*;
use crate::security::error::SecurityError;
use crate::tui_bridge::protocol::codes;

#[test]
fn capability_method_and_event_literals_are_fixed() {
    // tui `protocol/host_info.rs`、`protocol/doc.rs` 逐字照抄；两边各有一条单测钉住。
    assert_eq!(capabilities(), ["media.manage"]);
    assert!(handles("media.save_copy"));
    assert!(handles("media.transcribe"));
    assert!(!handles("media.write_image"));
    assert!(!handles("office.inspect"));
    assert_eq!(
        events::MEDIA_TRANSCRIBE_PROGRESS,
        "media.transcribe_progress"
    );
}

#[test]
fn transcribe_params_are_parsed_like_the_agent_tool() {
    let request = parse_request(&json!({
        "thread_id": " thread-1 ", "path": "talk.mp3", "speakers": true,
        "formats": ["srt", "md"], "start": "00:10", "end": null, "language": "zh",
    }))
    .expect("request");
    assert_eq!(request.thread_id, "thread-1");
    assert_eq!(request.path, "talk.mp3");
    for missing in ["thread_id", "path"] {
        let mut params = json!({ "thread_id": "thread-1", "path": "talk.mp3" });
        params.as_object_mut().expect("object").remove(missing);
        let error = parse_request(&params).err().expect(missing);
        assert_eq!(error.code, codes::BAD_REQUEST, "{missing}");
    }
}

#[test]
fn malformed_transcribe_params_are_rejected() {
    let base = || json!({ "thread_id": "thread-1", "path": "talk.mp3" });
    for (name, value) in [
        ("speakers", json!("yes")),
        ("timestamps", json!(1)),
        ("formats", json!("srt")),
        ("formats", json!([1])),
    ] {
        let mut params = base();
        params[name] = value;
        let error = parse_request(&params).err().expect(name);
        assert_eq!(error.code, codes::BAD_REQUEST, "{name}");
    }
    // 取值不对由转写自己的解析判，码沿用 `MEDIA_TRANSCRIBE_*`。
    let mut params = base();
    params["formats"] = json!(["doc"]);
    let error = parse_request(&params).err().expect("unknown format");
    assert!(
        error.code.starts_with("MEDIA_TRANSCRIBE_"),
        "{}",
        error.code
    );
}

#[test]
fn job_failures_keep_their_code_and_retry_hint() {
    let error = job_error(&JobError::ffmpeg_missing());
    assert_eq!(error.code, "MEDIA_TRANSCRIBE_FFMPEG_MISSING");
    assert!(error.detail.extra.contains_key("retryable"));
    assert!(
        !error.detail.extra.contains_key("asr_code"),
        "非识别阶段的失败不带 asr_code"
    );
    let denied = failure_error(Failure::Security(SecurityError::PathTraversal("x".into())));
    assert_eq!(denied.code, MEDIA_SAVE_SOURCE_DENIED);
}

#[test]
fn job_ids_are_unique() {
    let first = next_job_id();
    let second = next_job_id();
    assert!(first.starts_with(JOB_ID_PREFIX));
    assert_ne!(first, second);
}
