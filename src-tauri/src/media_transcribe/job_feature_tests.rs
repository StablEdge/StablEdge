//! 编排测试（说话人 / 时间戳 / 裁剪 / 分段标签）：只按能力声明 `features` 选模式，
//! 识别结果用 MH 定稿结构（`sentences`，显示字符串 `start` / `end` 加整数毫秒 `start_ms` / `end_ms`）。

use super::tests::{assert_temp_cleaned, options, query, run_job};
use super::*;
use crate::media_transcribe::constants::{
    WARNING_SPEAKERS_DROPPED, WARNING_SPEAKERS_PER_SEGMENT, WARNING_SPEAKER_MISSING,
    WARNING_TRIM_CLAMPED,
};
use crate::media_transcribe::options::TrimRequest;
use crate::media_transcribe::render::inline;
use crate::media_transcribe::test_support::{
    accepted, capability_with, completed, tone, Scripted, FULL_FEATURES,
};

#[tokio::test]
async fn undeclared_speakers_or_timestamps_fail_before_upload() {
    let fixture = tone("a.wav", 1.0);
    let cancel = AsrCancel::default();
    // modes 里有 text-spk-time，但没声明 features：按不支持。
    let undeclared = || capability_with(r#""text","text-spk-time""#, "{}", "{}");
    let transport = Scripted::new(vec![undeclared()]);
    let result = run_job(
        &fixture,
        &transport,
        "job-spk",
        options(true, false),
        &cancel,
    )
    .await;
    assert_eq!(
        result.unwrap_err().code,
        codes::MEDIA_TRANSCRIBE_DIARIZATION_UNSUPPORTED
    );
    assert_eq!(transport.paths().len(), 1);
    let transport = Scripted::new(vec![undeclared()]);
    let result = run_job(
        &fixture,
        &transport,
        "job-ts",
        options(false, true),
        &cancel,
    )
    .await;
    assert_eq!(
        result.unwrap_err().code,
        codes::MEDIA_TRANSCRIBE_TIMESTAMPS_UNSUPPORTED
    );
    assert_eq!(transport.paths().len(), 1);
}

#[tokio::test]
async fn timestamps_only_run_with_speakers_and_drop_them() {
    let fixture = tone("a.wav", 3.0);
    // 真实结构：带说话人、显示字符串、浮点秒和整数毫秒。
    let result = r#"{"text":"你好。","sentences":[{"index":0,"speaker":"SPK0","text":"你好。",
        "start":"000:00.12","end":"000:01.00","start_ms":120,"end_ms":1000,
        "start_s":0.12,"end_s":1.0}]}"#;
    let transport = Scripted::new(vec![
        capability_with(r#""text","text-spk-time""#, "{}", FULL_FEATURES),
        accepted("t1"),
        completed(result),
    ]);
    let cancel = AsrCancel::default();
    let outcome = run_job(
        &fixture,
        &transport,
        "job-drop",
        options(false, true),
        &cancel,
    )
    .await;
    let outcome = outcome.unwrap();
    assert_eq!(
        query(&transport, 1, "mode").as_deref(),
        Some("text-spk-time")
    );
    assert_eq!(
        inline(&outcome.transcript, true),
        "[000:00.12 - 000:01.00] 你好。"
    );
    assert_eq!(outcome.warnings, [WARNING_SPEAKERS_DROPPED]);
}

#[tokio::test]
async fn speakers_declared_but_absent_are_reported() {
    let fixture = tone("a.wav", 3.0);
    let result =
        r#"{"sentences":[{"index":0,"speaker":null,"text":"你好","start_ms":0,"end_ms":900}]}"#;
    let transport = Scripted::new(vec![
        capability_with(r#""text","text-spk""#, "{}", r#"{"diarization":true}"#),
        accepted("t1"),
        completed(result),
    ]);
    let cancel = AsrCancel::default();
    let outcome = run_job(
        &fixture,
        &transport,
        "job-nospk",
        options(true, false),
        &cancel,
    )
    .await;
    let outcome = outcome.unwrap();
    assert_eq!(query(&transport, 1, "mode").as_deref(), Some("text-spk"));
    assert_eq!(inline(&outcome.transcript, false), "你好");
    assert_eq!(outcome.warnings, [WARNING_SPEAKER_MISSING]);
}

#[tokio::test]
async fn trim_transcribes_only_the_range_and_shifts_times() {
    let fixture = tone("a.wav", 6.0);
    let result = r#"{"sentences":[{"index":0,"speaker":"SPK0","text":"中间","start_ms":500,"end_ms":1500}]}"#;
    let transport = Scripted::new(vec![
        capability_with(r#""text","text-spk-time""#, "{}", FULL_FEATURES),
        accepted("t1"),
        completed(result),
    ]);
    let mut wanted = options(false, true);
    wanted.trim = Some(TrimRequest {
        start_secs: 2.0,
        end_secs: Some(60.0),
    });
    let cancel = AsrCancel::default();
    let outcome = run_job(&fixture, &transport, "job-trim", wanted.clone(), &cancel).await;
    let outcome = outcome.unwrap();
    assert_eq!(
        query(&transport, 1, "mode").as_deref(),
        Some("text-spk-time")
    );
    let trim = outcome.trim.unwrap();
    assert_eq!(trim.start, 2.0);
    assert!((trim.end - 6.0).abs() < 0.1);
    assert_eq!(outcome.transcript.cues[0].times(), Some((2_500, 3_500)));
    assert_eq!(
        outcome.warnings,
        [WARNING_SPEAKERS_DROPPED, WARNING_TRIM_CLAMPED]
    );
    wanted.trim = Some(TrimRequest {
        start_secs: 30.0,
        end_secs: None,
    });
    let modes = r#""text-spk-time""#;
    let transport = Scripted::new(vec![capability_with(modes, "{}", FULL_FEATURES)]);
    let error = run_job(&fixture, &transport, "job-trim-out", wanted, &cancel).await;
    assert_eq!(
        error.unwrap_err().code,
        codes::MEDIA_TRANSCRIBE_TRIM_OUT_OF_RANGE
    );
    assert_eq!(transport.paths().len(), 1);
    assert_temp_cleaned(&fixture);
}

#[tokio::test]
async fn long_media_is_split_and_sentence_times_are_shifted() {
    // 0.25 MB 的单文件上限 → 每段不超过最短段长 60 秒：130 秒切成 3 段，
    // 每段 130 / 3 + 1 ≈ 44.3 秒，第二、三段从约 44.3 秒、88.7 秒开始。
    let fixture = tone("long.wav", 130.0);
    let sentence = |text: &str| {
        completed(&format!(
            r#"{{"sentences":[{{"index":0,"speaker":"SPK0","text":"{text}","start":"000:01.00",
                "end":"000:02.00","start_ms":1000,"end_ms":2000}}]}}"#
        ))
    };
    let transport = Scripted::new(vec![
        capability_with(
            r#""text-spk-time""#,
            r#"{"max_file_size_mb":0.25}"#,
            FULL_FEATURES,
        ),
        accepted("t1"),
        sentence("一"),
        accepted("t2"),
        sentence("二"),
        accepted("t3"),
        sentence("三"),
    ]);
    let cancel = AsrCancel::default();
    let outcome = run_job(
        &fixture,
        &transport,
        "job-long",
        options(true, true),
        &cancel,
    )
    .await;
    let outcome = outcome.unwrap();
    assert_eq!(outcome.segment_count, 3);
    let text = inline(&outcome.transcript, true);
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines.len(), 3);
    assert_eq!(lines[0], "[000:01.00 - 000:02.00] P1-SPK0: 一");
    assert!(lines[1].starts_with("[000:45.") && lines[1].ends_with("P2-SPK0: 二"));
    assert!(lines[2].starts_with("[001:29.") && lines[2].ends_with("P3-SPK0: 三"));
    assert_eq!(outcome.warnings, [WARNING_SPEAKERS_PER_SEGMENT]);
    assert_temp_cleaned(&fixture);
}
