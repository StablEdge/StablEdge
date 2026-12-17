use super::*;

#[test]
fn enabled_capability_keeps_models_and_constraints() {
    let body = br#"{
        "enabled": true,
        "modes": ["text", "text-spk", "future-mode"],
        "max_upload_bytes": 209715200,
        "default_model": "m-default",
        "models": [
            {"model": "m-default", "modes": ["text"], "capabilities": ["punctuation"],
             "timeout_seconds": 30.5,
             "constraints": {"max_file_size_mb": 50, "max_duration_seconds": 300, "formats": ["wav"]}},
            {"model": "m-spk", "modes": ["text", "text-spk"], "constraints": {}},
            {"model": "m-bare", "modes": ["text-spk-time"]}
        ]
    }"#;
    let capability = capability(body).unwrap();
    assert!(capability.enabled);
    assert_eq!(capability.reason, None);
    assert_eq!(capability.modes, vec![AsrMode::Text, AsrMode::TextSpk]);
    assert_eq!(capability.max_upload_bytes, 209_715_200);
    let first = &capability.models[0];
    assert_eq!(first.timeout_seconds, Some(31));
    assert_eq!(first.constraints.max_duration_seconds, Some(300.0));
    assert_eq!(
        first.constraints.formats.as_deref(),
        Some(&["wav".to_string()][..])
    );
    assert_eq!(capability.models[1].constraints, AsrConstraints::default());
    assert_eq!(capability.models[2].constraints, AsrConstraints::default());
}

#[test]
fn model_choice_prefers_default_then_first_supporting() {
    let body = br#"{"enabled": true, "modes": ["text", "text-spk"], "default_model": "a",
        "models": [{"model": "a", "modes": ["text"]}, {"model": "b", "modes": ["text", "text-spk"]}]}"#;
    let capability = capability(body).unwrap();
    assert_eq!(capability.model_for(AsrMode::Text).unwrap().model, "a");
    assert_eq!(capability.model_for(AsrMode::TextSpk).unwrap().model, "b");
    assert!(capability.model_for(AsrMode::TextSpkTime).is_none());
    assert!(capability.supports(AsrMode::Text));
    assert!(!capability.supports(AsrMode::TextSpkTime));
}

#[test]
fn upload_check_applies_global_and_model_limits() {
    let body = br#"{"enabled": true, "modes": ["text"], "max_upload_bytes": 1000,
        "models": [
            {"model": "limited", "modes": ["text"],
             "constraints": {"max_file_size_mb": 0.0005, "max_duration_seconds": 60, "formats": ["WAV", "mp3"]}},
            {"model": "open", "modes": ["text"], "constraints": {}}
        ]}"#;
    let capability = capability(body).unwrap();
    let limited = Some(&capability.models[0]);
    let open = Some(&capability.models[1]);
    let kind = |result: Result<(), AsrError>| result.unwrap_err().kind;
    assert!(capability
        .check_upload(open, "flac", 1000, Some(3600.0))
        .is_ok());
    assert_eq!(
        kind(capability.check_upload(open, "wav", 1001, None)),
        AsrErrorKind::TooLarge
    );
    // 0.0005 MB ≈ 524 字节。
    assert!(capability
        .check_upload(limited, "wav", 500, Some(60.0))
        .is_ok());
    assert_eq!(
        kind(capability.check_upload(limited, "wav", 600, None)),
        AsrErrorKind::TooLarge
    );
    assert_eq!(
        kind(capability.check_upload(limited, "wav", 10, Some(61.0))),
        AsrErrorKind::TooLarge
    );
    assert_eq!(
        kind(capability.check_upload(limited, "ogg", 10, None)),
        AsrErrorKind::FormatUnsupported
    );
    assert!(capability.check_upload(None, "ogg", 10, None).is_ok());
}

#[test]
fn disabled_capability_reports_reason() {
    let disabled = capability(br#"{"enabled": false, "reason": "no_models"}"#).unwrap();
    assert_eq!(disabled.reason, Some(AsrUnavailableReason::NoModels));
    assert!(!disabled.supports(AsrMode::Text));
    let unknown = capability(br#"{"enabled": false, "reason": "something_new"}"#).unwrap();
    assert_eq!(unknown.reason, Some(AsrUnavailableReason::Other));
    let missing = capability(br#"{"enabled": false}"#).unwrap();
    assert_eq!(missing.reason, Some(AsrUnavailableReason::Other));
}

#[test]
fn require_maps_unavailability_to_error_kinds() {
    let kind = |body: &[u8]| {
        capability(body)
            .unwrap()
            .require(AsrMode::Text)
            .unwrap_err()
            .kind
    };
    assert_eq!(
        kind(br#"{"enabled": false, "reason": "disabled"}"#),
        AsrErrorKind::Disabled
    );
    assert_eq!(
        kind(br#"{"enabled": false, "reason": "enterprise_identity_required"}"#),
        AsrErrorKind::EnterpriseIdentityRequired
    );
    assert_eq!(
        kind(br#"{"enabled": false, "reason": "no_models"}"#),
        AsrErrorKind::Unavailable
    );
    assert_eq!(
        kind(br#"{"enabled": true, "modes": ["text-spk"], "models": [{"model": "a", "modes": ["text-spk"]}]}"#),
        AsrErrorKind::Unavailable
    );
    let ok = capability(
        br#"{"enabled": true, "modes": ["text"], "models": [{"model": "a", "modes": ["text"]}]}"#,
    )
    .unwrap();
    assert_eq!(ok.require(AsrMode::Text).unwrap().model, "a");
}

#[test]
fn malformed_bodies_are_protocol_errors() {
    assert_eq!(
        capability(b"<html>").unwrap_err().kind,
        AsrErrorKind::Protocol
    );
    assert_eq!(
        accepted_task_id(br#"{"task_id": " "}"#).unwrap_err().kind,
        AsrErrorKind::Protocol
    );
    assert_eq!(
        task(br#"{"status": "mystery"}"#).unwrap_err().kind,
        AsrErrorKind::Protocol
    );
    assert_eq!(
        task(br#"{"status": "completed", "result": {}}"#)
            .unwrap_err()
            .kind,
        AsrErrorKind::Protocol
    );
}

#[test]
fn accepted_task_id_is_kept_verbatim() {
    let body = br#"{"task_id": "opaque.Token==", "status": "waiting", "mode": "text"}"#;
    assert_eq!(accepted_task_id(body).unwrap(), "opaque.Token==");
}

#[test]
fn task_results_are_parsed_by_shape() {
    // 含中文的样例用 str 再转字节：原始字节串里只能写 ASCII。
    let text = task(
        r#"{"status": "completed", "result": {"text": "你好"},
        "usage": {"audio_seconds": 3.2, "reused": true}, "model": "m"}"#
            .as_bytes(),
    )
    .unwrap();
    assert_eq!(
        text.state,
        AsrTaskState::Completed(AsrResult::Text("你好".into()))
    );
    assert_eq!(
        text.usage,
        Some(AsrUsage {
            audio_seconds: 3.2,
            reused: true
        })
    );
    assert_eq!(text.model.as_deref(), Some("m"));

    let dialogue = task(
        r#"{"status": "completed", "result": {"dialogue": ["SPK0：a", "SPK1：b"]}}"#.as_bytes(),
    )
    .unwrap();
    let AsrTaskState::Completed(result) = dialogue.state else {
        panic!("not completed")
    };
    assert_eq!(result.plain_text(), "SPK0：a\nSPK1：b");

    // 真实结构：时间同时有 `MMM:SS.ss` 字符串、浮点秒和整数毫秒，只读整数毫秒。
    let sentences = task(
        r#"{"status": "completed", "result": {"sentences": [
        {"index": 0, "speaker": 1, "text": "一", "start": "000:00.00", "end": "000:01.50",
         "start_ms": 0, "end_ms": 1500},
        {"index": 1, "speaker": "SPK2", "text": "二", "start": 1.5, "end": 2.0,
         "start_ms": 1500, "end_ms": 2000.0}]}}"#
            .as_bytes(),
    )
    .unwrap();
    let AsrTaskState::Completed(AsrResult::Sentences(items)) = sentences.state else {
        panic!("not sentences")
    };
    assert_eq!(items[0].speaker.as_deref(), Some("1"));
    assert_eq!(items[1].speaker.as_deref(), Some("SPK2"));
    assert_eq!((items[0].start_ms, items[0].end_ms), (Some(0), Some(1500)));
    assert_eq!(items[1].end_ms, Some(2000));
}

#[test]
fn finalized_sentence_shape_reads_only_integer_millis() {
    // MH 定稿形状：`start` / `end` 是显示用字符串（按 f64 读会整个解析失败），`start_s` /
    // `end_s` 是浮点秒，都不读；只读 `start_ms` / `end_ms`。旧任务的结果里它们是 null。
    let status = task(
        r#"{"status": "completed", "result": {"sentences": [
          {"index": 0, "speaker": null, "text": "你好。", "start": "000:00.12", "end": "000:01.00",
           "start_ms": 120, "end_ms": 1000, "start_s": 0.12, "end_s": 1.0},
          {"index": 1, "speaker": "SPK1", "text": "再见。", "start": "000:01.00", "end": "000:02.00",
           "start_ms": null, "end_ms": null, "start_s": 1.0, "end_s": 2.0}]}}"#
            .as_bytes(),
    )
    .unwrap();
    let AsrTaskState::Completed(AsrResult::Sentences(items)) = status.state else {
        panic!("not sentences")
    };
    assert_eq!(items.len(), 2);
    assert_eq!(items[0].speaker, None);
    assert_eq!(
        (items[0].start_ms, items[0].end_ms),
        (Some(120), Some(1000))
    );
    assert_eq!(items[1].speaker.as_deref(), Some("SPK1"));
    assert_eq!((items[1].start_ms, items[1].end_ms), (None, None));
    let empty = task(br#"{"status": "completed", "result": {"sentences": []}}"#).unwrap();
    assert_eq!(
        empty.state,
        AsrTaskState::Completed(AsrResult::Sentences(Vec::new()))
    );
}

#[test]
fn model_features_are_read_strictly() {
    // 契约里没有的模式（如 text-time）宽松跳过。
    let body = br#"{"enabled": true, "modes": ["text", "text-time"],
        "models": [
            {"model": "a", "modes": ["text", "text-time"],
             "features": {"diarization": "yes", "segment_timestamps": true, "future": 1}},
            {"model": "b", "modes": ["text"], "features": null}
        ]}"#;
    let capability = capability(body).unwrap();
    assert_eq!(capability.modes, vec![AsrMode::Text]);
    assert_eq!(capability.models[0].modes, vec![AsrMode::Text]);
    let a = capability.models[0].features;
    assert!(!a.diarization);
    assert!(a.segment_timestamps);
    assert_eq!(capability.models[1].features, AsrFeatures::default());
}

#[test]
fn pending_failed_and_cancelled_states() {
    assert_eq!(
        task(br#"{"status": "waiting"}"#).unwrap().state,
        AsrTaskState::Waiting
    );
    assert_eq!(
        task(br#"{"status": "processing"}"#).unwrap().state,
        AsrTaskState::Processing
    );
    assert_eq!(
        task(br#"{"status": "cancelled"}"#).unwrap().state,
        AsrTaskState::Cancelled
    );
    assert_eq!(
        task(r#"{"status": "failed", "error": "识别失败"}"#.as_bytes())
            .unwrap()
            .state,
        AsrTaskState::Failed("识别失败".into())
    );
    assert_eq!(
        task(r#"{"status": "failed", "error": {"code": "X", "message": "坏了"}}"#.as_bytes())
            .unwrap()
            .state,
        AsrTaskState::Failed("坏了".into())
    );
}
